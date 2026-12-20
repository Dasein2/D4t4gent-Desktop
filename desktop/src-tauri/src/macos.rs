use objc2::MainThreadMarker;
use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn, NSModalResponseOK, NSOpenPanel};
use objc2_foundation::{NSString, NSURL};
use std::{
    fs::{self, File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};
use tauri::{
    menu::{
        AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Native, Submenu, WINDOW_SUBMENU_ID,
    },
    tray::TrayIconBuilder,
    App, Manager,
};

pub fn private_files() {
    // Set before the first thread. The child engine inherits private default permissions too.
    unsafe {
        libc::umask(0o077);
    }
}

// Launch Services handles ordinary reopens. Lock the actual profile even if two
// application copies are started directly, without sending argv or cwd to /tmp.
pub fn lock_profile(dir: &Path) -> Result<File, &'static str> {
    let unavailable = "无法安全打开工作台数据目录，请检查当前用户的访问权限。";
    fs::create_dir_all(dir).map_err(|_| unavailable)?;
    let meta = fs::symlink_metadata(dir).map_err(|_| unavailable)?;
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o022 != 0 {
        return Err(unavailable);
    }
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("desktop.lock"))
        .map_err(|_| unavailable)?;
    file.try_lock()
        .map_err(|_| "此用户已有运行中的 D4t4gent。请从程序坞或菜单栏打开工作台。")?;
    Ok(file)
}

pub fn warn(text: &str) {
    let alert = NSAlert::new(MainThreadMarker::new().expect("AppKit main thread"));
    alert.setMessageText(&NSString::from_str("D4t4gent"));
    alert.setInformativeText(&NSString::from_str(text));
    alert.addButtonWithTitle(&NSString::from_str("好"));
    alert.runModal();
}

pub fn confirm_discard_sql() -> bool {
    let alert = NSAlert::new(MainThreadMarker::new().expect("AppKit main thread"));
    alert.setMessageText(&NSString::from_str("要放弃未保存的 SQL 草稿吗？"));
    alert.setInformativeText(&NSString::from_str(
        "退出后，所有窗口中尚未保存的草稿都会丢失。",
    ));
    alert.addButtonWithTitle(&NSString::from_str("取消"));
    alert.addButtonWithTitle(&NSString::from_str("放弃并退出"));
    alert.runModal() == NSAlertSecondButtonReturn
}

pub fn choose(start: &Path) -> Option<String> {
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new()?);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setCanCreateDirectories(true);
    panel.setAllowsMultipleSelection(false);
    if crate::locations::check_path(start, "起始位置", 180).is_ok() {
        if let Some(folder) = start
            .ancestors()
            .find(|p| p.is_dir())
            .and_then(Path::to_str)
        {
            panel.setDirectoryURL(Some(&NSURL::fileURLWithPath_isDirectory(
                &NSString::from_str(folder),
                true,
            )));
        }
    }
    if panel.runModal() != NSModalResponseOK {
        return None;
    }
    panel.URL()?.path().map(|path| path.to_string())
}

// Let the workbench flush draft flags and ask about a running analysis first.
// The boot page and a failed engine have no web handler. They can still quit.
pub fn request_quit(app: &tauri::AppHandle) {
    let state = app.state::<crate::Desktop>();
    let port = state.port.load(std::sync::atomic::Ordering::Acquire);
    if port != 0 {
        if let Some(window) = app.get_webview_window("main") {
            let handle = app.clone();
            if window
                .eval_with_callback(
                    "[window.dispatchEvent(new Event('d4-request-quit',{cancelable:true}))]",
                    move |result| {
                        if serde_json::from_str::<[bool; 1]>(&result).ok() != Some([false]) {
                            crate::quit(&handle, false);
                        }
                    },
                )
                .is_ok()
            {
                return;
            }
        }
    }
    crate::quit(app, false);
}

pub fn install_menu(app: &mut App) -> tauri::Result<()> {
    let about = AboutMetadata {
        name: Some("D4t4gent".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        authors: Some(vec!["Dasein2".into()]),
        ..Default::default()
    };
    let restore = MenuItem::with_id(app, "restore", "打开工作台", true, None::<&str>)?;
    let locations = MenuItem::with_id(app, "locations", "存储位置…", true, Some("Cmd+,"))?;
    let quit = MenuItem::with_id(app, "quit", "退出 D4t4gent", true, Some("Cmd+Q"))?;
    let app_menu = Submenu::with_items(
        app,
        "D4t4gent",
        true,
        &[
            &Native::about(app, Some("关于 D4t4gent"), Some(about))?,
            &locations,
            &Native::separator(app)?,
            &Native::services(app, Some("服务"))?,
            &Native::separator(app)?,
            &Native::hide(app, Some("隐藏 D4t4gent"))?,
            &Native::hide_others(app, Some("隐藏其他应用"))?,
            &Native::show_all(app, Some("全部显示"))?,
            &Native::separator(app)?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &Native::undo(app, Some("撤销"))?,
            &Native::redo(app, Some("重做"))?,
            &Native::separator(app)?,
            &Native::cut(app, Some("剪切"))?,
            &Native::copy(app, Some("复制"))?,
            &Native::paste(app, Some("粘贴"))?,
            &Native::select_all(app, Some("全选"))?,
        ],
    )?;
    // Leave Cmd+W to the workbench so an unsaved tab can veto its removal.
    let windows = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "窗口",
        true,
        &[
            &restore,
            &MenuItem::with_id(app, "close-tab", "关闭标签页", true, Some("Cmd+W"))?,
            &MenuItem::with_id(app, "close-window", "关闭窗口", true, Some("Cmd+Shift+W"))?,
            &Native::separator(app)?,
            &Native::minimize(app, Some("最小化"))?,
            &Native::maximize(app, Some("缩放"))?,
            &Native::fullscreen(app, Some("切换全屏幕"))?,
        ],
    )?;
    app.set_menu(Menu::with_items(app, &[&app_menu, &edit, &windows])?)?;
    let tray = Menu::with_items(
        app,
        &[&restore, &locations, &Native::separator(app)?, &quit],
    )?;
    TrayIconBuilder::with_id("workbench")
        .icon_templated(tauri::include_image!("../../web/brand/icon-32.png"))
        .tooltip("D4t4gent · 打开工作台")
        .menu(&tray)
        .show_menu_on_left_click(true)
        .build(app)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "restore" => crate::restore(app),
        "locations" => {
            let _ = app.show();
            crate::setup::open(app);
        }
        "quit" => request_quit(app),
        action @ ("close-tab" | "close-window") => {
            if let Some(w) = app
                .webview_windows()
                .into_values()
                .find(|w| w.is_focused().unwrap_or(false))
            {
                if action == "close-tab"
                    && w.label() != "locations"
                    && app
                        .state::<crate::Desktop>()
                        .port
                        .load(std::sync::atomic::Ordering::Acquire)
                        != 0
                {
                    let _ = w.eval("window.dispatchEvent(new Event('d4-close-tab'))");
                } else {
                    let _ = w.close();
                }
            }
        }
        _ => (),
    });
    crate::notifications::install(app.handle());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profile_lock_survives_competing_instances_and_rejects_symlinks() {
        let dir = std::env::temp_dir().join(crate::runtime::secret().unwrap());
        let file = lock_profile(&dir).unwrap();
        assert!(lock_profile(&dir).is_err());
        drop(file);
        drop(lock_profile(&dir).unwrap());
        fs::remove_file(dir.join("desktop.lock")).unwrap();
        std::os::unix::fs::symlink("other", dir.join("desktop.lock")).unwrap();
        assert!(lock_profile(&dir).is_err());
        fs::remove_file(dir.join("desktop.lock")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
