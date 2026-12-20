use crate::Desktop;
use block2::{DynBlock, RcBlock};
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{Bool, ProtocolObject},
    AnyThread, DefinedClass,
};
use objc2_foundation::{NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
    UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use std::{cell::OnceCell, sync::atomic::Ordering};
use tauri::{AppHandle, Manager};

// The center has a weak delegate. Keep a strong reference for the app lifetime.
thread_local! {
    static DELEGATE: OnceCell<Retained<NoticeDelegate>> = const { OnceCell::new() };
}

define_class!(
    // SAFETY: NSObject permits subclassing. The only ivar is a thread-safe handle.
    #[unsafe(super = NSObject)]
    #[ivars = AppHandle]
    struct NoticeDelegate;
    unsafe impl NSObjectProtocol for NoticeDelegate {}
    unsafe impl UNUserNotificationCenterDelegate for NoticeDelegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn received(
            &self,
            _center: &UNUserNotificationCenter,
            _response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let app = self.ivars().clone();
            let _ = self
                .ivars()
                .run_on_main_thread(move || crate::restore(&app));
            done.call(());
        }
    }
);

pub fn install(app: &AppHandle) {
    DELEGATE.with(|cell| {
        let delegate = cell.get_or_init(|| {
            let object = NoticeDelegate::alloc().set_ivars(app.clone());
            // SAFETY: NSObject's initializer returns the initialized delegate.
            unsafe { msg_send![super(object), init] }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .setDelegate(Some(ProtocolObject::from_ref(&**delegate)));
    });
}

fn notify(title: &'static str) {
    let Ok(id) = crate::runtime::secret() else {
        return;
    };
    let handler = RcBlock::new(move |allowed: Bool, _: *mut NSError| {
        if !allowed.as_bool() {
            return;
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str("打开工作台查看详情。"));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&id),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Badge,
            &handler,
        );
}

fn badge(app: &AppHandle, count: usize) {
    let label = match count {
        0 => None,
        1..=9 => Some(count.to_string()),
        _ => Some("9+".to_owned()),
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_badge_label(label.clone());
    }
    if let Some(tray) = app.tray_by_id("workbench") {
        let _ = tray.set_title(label);
    }
}

pub fn clear_attention(app: &AppHandle) {
    if app.state::<Desktop>().unread.swap(0, Ordering::Relaxed) != 0 {
        badge(app, 0);
    }
}

fn background(app: &AppHandle, title: &'static str, task: bool) {
    let ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = ui.state::<Desktop>();
        if state.closing.load(Ordering::Acquire)
            || ui
                .get_webview_window("main")
                .is_none_or(|w| w.is_focused().unwrap_or(false))
        {
            return;
        }
        if task {
            badge(&ui, state.unread.fetch_add(1, Ordering::Relaxed) + 1);
        }
        notify(title);
    });
}

pub fn task_finished(app: &AppHandle, status: &str) {
    if let Some(title) = crate::notification_title(status) {
        background(app, title, true);
    }
}

pub fn mcp_pending(app: &AppHandle) {
    background(app, "MCP 查询待确认", false);
}
