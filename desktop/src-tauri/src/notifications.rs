use super::Desktop;
use std::sync::atomic::Ordering;
use tauri::{image::Image, AppHandle, Manager, UserAttentionType};
use windows::{
    core::{Result, HSTRING},
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    UI::Notifications::{ToastNotification, ToastNotificationManager},
};

pub const TRAY_TITLE: &str = "D4t4gent · 打开工作台";

// Ten 32px tiles per row (1..9, 9+). Windows composites the first row onto the
// taskbar icon. The tray needs a complete icon, including the mark, in row two.
const BADGES: Image<'static> = tauri::include_image!("badges.png");

fn badge(count: usize, tray: bool) -> Image<'static> {
    let left = (count.clamp(1, 10) - 1) * 32 * 4;
    let pixels = BADGES
        .rgba()
        .chunks_exact(BADGES.width() as usize * 4)
        .skip(if tray { 32 } else { 0 })
        .take(32)
        .flat_map(|row| &row[left..left + 32 * 4])
        .copied()
        .collect();
    Image::new_owned(pixels, 32, 32)
}

// Only fixed copy can reach the lock screen, taskbar or notification history.
fn message(status: &str) -> Option<&'static str> {
    match status {
        "succeeded" => Some("分析任务已完成"),
        "failed" => Some("分析任务失败"),
        "incomplete" => Some("分析任务未完成"),
        _ => None,
    }
}

pub fn clear_attention(app: &AppHandle) {
    if app.state::<Desktop>().unread.swap(0, Ordering::Relaxed) == 0 {
        return;
    }
    if let Some(tray) = app.tray_by_id("workbench") {
        let _ = tray.set_icon(app.default_window_icon().cloned());
        let _ = tray.set_tooltip(Some(TRAY_TITLE));
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_overlay_icon(None);
        let _ = window.request_user_attention(None);
    }
}

pub(super) fn mark_unread(app: &AppHandle) {
    let state = app.state::<Desktop>();
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if state.closing.load(Ordering::Acquire) || window.is_focused().unwrap_or(false) {
        return;
    }
    let count = state.unread.fetch_add(1, Ordering::Relaxed) + 1;
    if let Some(tray) = app.tray_by_id("workbench") {
        let _ = tray.set_icon(Some(badge(count, true)));
        let _ = tray.set_tooltip(Some(format!("D4t4gent · {count} 条任务提醒")));
    }
    let _ = window.set_overlay_icon(Some(badge(count, false)));
    let _ = window.request_user_attention(Some(UserAttentionType::Informational));
}

pub fn task_finished(app: &AppHandle, status: &str) {
    let Some(title) = message(status) else { return };
    // Serialize badge updates with the main window's focus events.
    let ui = app.clone();
    let _ = app.run_on_main_thread(move || mark_unread(&ui));
    // This callback runs on the private pipe reader thread, outside the UI apartment.
    // Windows may suppress banners. Never interrupt the analysis or force focus.
    let handle = app.clone();
    let _ = show(&app.config().identifier, title, move || {
        super::restore(&handle)
    });
}

// Transient approvals never add a permanent task badge. A click only restores the
// workbench. No client, asset, document or SQL text crosses the private pipe.
pub fn mcp_pending(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_focused().unwrap_or(false) {
        return;
    }
    let handle = app.clone();
    let _ = show(&app.config().identifier, "MCP 查询待确认", move || {
        super::restore(&handle)
    });
}

fn show(app_id: &str, title: &str, activate: impl Fn() + Send + 'static) -> Result<()> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let result = (|| {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(format!(
            r#"<toast><visual><binding template="ToastGeneric"><text>{title}</text><text>打开工作台查看详情。</text></binding></visual></toast>"#
        )))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        #[cfg(test)]
        toast.SetSuppressPopup(true)?;
        toast.Activated(&TypedEventHandler::new(move |_, _| {
            activate();
            Ok(())
        }))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)
    })();
    unsafe { RoUninitialize() };
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Requires a disposable, registered Windows notification identity"]
    fn windows_notification_history() -> Result<()> {
        let id = std::env::var("D4_TEST_NOTIFICATION_ID").unwrap();
        assert!(id.starts_with("app.d4t4gent.test."));
        let title = message("succeeded").unwrap();
        show(&id, title, || {})?;
        let id = HSTRING::from(id);
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        let result = (|| -> Result<bool> {
            let history = ToastNotificationManager::History()?;
            for _ in 0..50 {
                let items = history.GetHistoryWithId(&id)?;
                if items.Size()? > 0 {
                    let xml = items.GetAt(0)?.Content()?.GetXml()?.to_string();
                    history.ClearWithId(&id)?;
                    return Ok(xml.contains(title));
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Ok(false)
        })();
        unsafe { RoUninitialize() };
        assert!(result?, "Notification did not reach Windows history");
        Ok(())
    }

    #[test]
    fn badge_tiles_are_distinct_and_cap_at_nine_plus() {
        assert_eq!((BADGES.width(), BADGES.height()), (320, 64));
        for tray in [false, true] {
            let mut tiles = std::collections::HashSet::new();
            for count in 1..=10 {
                let icon = badge(count, tray);
                assert_eq!(icon.rgba().len(), 32 * 32 * 4);
                assert!(tiles.insert(icon.rgba().to_vec()));
            }
            assert_eq!(badge(11, tray).rgba(), badge(10, tray).rgba());
        }
        assert_ne!(badge(1, true).rgba(), badge(1, false).rgba());
    }

    #[test]
    fn only_explicit_terminal_states_have_notifications() {
        assert_eq!(message("succeeded"), Some("分析任务已完成"));
        assert_eq!(message("failed"), Some("分析任务失败"));
        assert_eq!(message("incomplete"), Some("分析任务未完成"));
        for status in [
            "cancelled",
            "waiting_for_user",
            "running",
            "queued",
            "<text/>",
        ] {
            assert_eq!(message(status), None);
        }
    }
}
