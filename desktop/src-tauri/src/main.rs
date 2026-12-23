#![cfg_attr(windows, windows_subsystem = "windows")]
mod locations;
#[cfg(target_os = "macos")]
mod macos;
#[cfg_attr(target_os = "macos", path = "macos/notifications.rs")]
mod notifications;
mod runtime;
mod setup;
#[cfg(all(test, windows))]
mod tray_test;

use std::{
    collections::HashSet,
    env,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread,
};
#[cfg(windows)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

#[derive(Default)]
struct Desktop {
    #[cfg(target_os = "macos")]
    lock: Mutex<Option<std::fs::File>>,
    child: Mutex<Option<runtime::Runtime>>,
    port: Arc<AtomicU16>,
    unread: AtomicUsize,
    extra_windows: AtomicUsize,
    dirty_windows: Mutex<HashSet<String>>,
    prompting: AtomicBool,
    closing: AtomicBool,
}

fn stop(app: &AppHandle) {
    let state = app.state::<Desktop>();
    state.closing.store(true, Ordering::Release);
    if let Some(mut runtime) = state.child.lock().unwrap().take() {
        runtime.stop();
    };
    #[cfg(target_os = "macos")]
    state.lock.lock().unwrap().take();
}

// Never show questions, SQL, result data or a connection name on the lock screen.
fn notification_title(status: &str) -> Option<&'static str> {
    match status {
        "succeeded" => Some("分析任务已完成"),
        "failed" => Some("分析任务失败"),
        "incomplete" => Some("分析任务未完成"),
        _ => None,
    }
}
fn restore(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
fn quit(app: &AppHandle, restart: bool) {
    #[cfg(target_os = "macos")]
    if objc2::MainThreadMarker::new().is_none() {
        let ui = app.clone();
        let _ = app.run_on_main_thread(move || quit(&ui, restart));
        return;
    }
    let state = app.state::<Desktop>();
    if state.closing.load(Ordering::Acquire) || state.prompting.swap(true, Ordering::AcqRel) {
        return;
    }
    let unsaved = !state.dirty_windows.lock().unwrap().is_empty();
    #[cfg(target_os = "macos")]
    if unsaved {
        let _ = app.show();
    }
    if unsaved && !setup::confirm_discard_sql() {
        state.prompting.store(false, Ordering::Release);
        return;
    }
    if state.closing.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
        stop(&app);
        if restart {
            app.restart();
        } else {
            app.exit(0);
        }
    });
}
fn command(app: &AppHandle, action: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    match action {
        "hide" => {
            let _ = window.hide();
        }
        "minimize" => {
            let _ = window.minimize();
        }
        "maximize" => {
            if window.is_maximized().unwrap_or(false) {
                let _ = window.unmaximize();
            } else {
                let _ = window.maximize();
            }
        }
        "drag" => {
            let _ = window.start_dragging();
        }
        "restore" => restore(app),
        "locations" => setup::open(app),
        "open-exports" => {
            // The webview can request only the current export folder, never a path or URL.
            let dir = app.state::<locations::Storage>().exports.clone();
            let _ = app.run_on_main_thread(move || {
                if !setup::open_exports(&dir) {
                    setup::warn("无法打开导出目录，请在「存储位置」中检查目录是否可用。");
                }
            });
        }
        "quit" => quit(app, false),
        "retry" => quit(app, true),
        _ => {}
    }
}

#[cfg(windows)]
const SHELL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(target_os = "macos")]
const SHELL_ORIGIN: &str = "tauri://localhost";

fn local_document(url: &tauri::Url, path: &str) -> bool {
    url.as_str().split('#').next() == Some(format!("{SHELL_ORIGIN}{path}").as_str())
}

fn boot_page(url: &tauri::Url) -> bool {
    local_document(url, "/index.html") || local_document(url, "/")
}

fn allowed_navigation(url: &tauri::Url, port: u16) -> bool {
    if port == 0 {
        boot_page(url)
    } else {
        url.as_str() == format!("http://127.0.0.1:{port}/")
    }
}

// Custom commands are confined to our packaged boot and tray documents.
// The workbench receives no general Tauri IPC or shell permissions.
#[tauri::command]
fn shell_action(window: WebviewWindow, action: String) {
    let Ok(url) = window.url() else { return };
    match window.label() {
        "main" if boot_page(&url) => (),
        #[cfg(windows)]
        "tray" if local_document(&url, "/tray.html") => {
            let _ = window.hide();
        }
        _ => return,
    }
    match action.as_str() {
        "quit" | "restore" | "retry" => command(window.app_handle(), &action),
        _ => {}
    }
}

#[cfg(target_os = "macos")]
fn data_dir() -> PathBuf {
    dirs::data_dir()
        .expect("macOS user profile")
        .join("D4t4gent")
}

#[cfg(windows)]
fn data_dir() -> PathBuf {
    PathBuf::from(env::var_os("LOCALAPPDATA").expect("Windows profile")).join("D4t4gent")
}
#[cfg(windows)]
fn tray_click(app: &AppHandle, button: MouseButton, x: f64, y: f64) {
    match button {
        MouseButton::Left => restore(app),
        MouseButton::Right => show_tray(app.clone(), x, y),
        _ => {}
    }
}

#[cfg(windows)]
fn tray_theme(dir: &std::path::Path) -> &'static str {
    let prefs = std::fs::read(dir.join("desktop.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    match prefs.as_ref().and_then(|p| p["data-agent-theme"].as_str()) {
        Some("dark") => "dark",
        Some("light") => "light",
        _ => "",
    }
}

#[cfg(windows)]
fn show_tray(app: AppHandle, x: f64, y: f64) {
    // Creating WebView2 synchronously in a Windows tray callback can deadlock.
    thread::spawn(move || {
        let storage = app.state::<locations::Storage>();
        let theme = tray_theme(&storage.data);
        let menu = if let Some(menu) = app.get_webview_window("tray") {
            let _ = menu.eval(format!("document.documentElement.dataset.theme='{theme}'"));
            menu
        } else {
            let result =
                WebviewWindowBuilder::new(&app, "tray", WebviewUrl::App("tray.html".into()))
                    .title("D4t4gent")
                    .inner_size(190., 122.)
                    .visible(false)
                    .decorations(false)
                    .skip_taskbar(true)
                    .resizable(false)
                    .always_on_top(true)
                    .devtools(false)
                    .data_directory(storage.webview())
                    .initialization_script(format!("window.d4Theme='{theme}'"))
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_navigation(|url| local_document(url, "/tray.html"))
                    .build();
            let Ok(menu) = result else {
                restore(&app);
                return;
            };
            let weak = app.clone();
            menu.on_window_event(move |evt| {
                if matches!(evt, WindowEvent::Focused(false)) {
                    if let Some(menu) = weak.get_webview_window("tray") {
                        // WebView2 briefly transfers focus from the frame to the
                        // document on first show. Ignore that transient blur.
                        thread::spawn(move || {
                            thread::sleep(std::time::Duration::from_millis(100));
                            if matches!(menu.is_focused(), Ok(false)) {
                                let _ = menu.hide();
                            }
                        });
                    }
                }
            });
            menu
        };
        let scale = menu.scale_factor().unwrap_or(1.);
        let (w, h) = menu
            .outer_size()
            .map(|size| (size.width as i32, size.height as i32))
            .unwrap_or(((190. * scale) as i32, (122. * scale) as i32));
        let mut px = x as i32 - w / 2;
        let mut py = y as i32 - h - 8;
        if let Ok(Some(monitor)) = app.monitor_from_point(x, y) {
            let area = monitor.work_area();
            let gap = (6. * scale).ceil() as i32;
            px = px.clamp(
                area.position.x + gap,
                (area.position.x + area.size.width as i32 - w - gap).max(area.position.x + gap),
            );
            py = py.clamp(
                area.position.y + gap,
                (area.position.y + area.size.height as i32 - h - gap).max(area.position.y + gap),
            );
        }
        let _ = menu.set_position(tauri::PhysicalPosition::new(px, py));
        let _ = menu.show();
        let _ = menu.set_focus();
    });
}
fn report_failure(app: &AppHandle) {
    if app.state::<Desktop>().closing.load(Ordering::Acquire) {
        return;
    }
    app.state::<Desktop>().port.store(0, Ordering::Release);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.navigate(format!("{SHELL_ORIGIN}/index.html#failed").parse().unwrap());
        let _ = w.eval("window.dispatchEvent(new Event('d4-failure'))");
    }
}

fn workbench_window(
    app: &AppHandle,
    storage: &locations::Storage,
    token: &str,
    id: &str,
) -> tauri::Result<WebviewWindow> {
    let exports = storage.exports.clone();
    let port = app.state::<Desktop>().port.clone();
    let (label, url) = if id.is_empty() {
        ("main".to_owned(), WebviewUrl::App("index.html".into()))
    } else {
        let p = port.load(Ordering::Acquire);
        (
            format!("workspace-{id}"),
            WebviewUrl::External(format!("http://127.0.0.1:{p}/").parse().unwrap()),
        )
    };
    WebviewWindowBuilder::new(app,label,url)
        .title("D4t4gent").inner_size(1320.,850.).min_inner_size(840.,570.)
        .decorations(cfg!(target_os = "macos")).shadow(true).center().disable_drag_drop_handler().devtools(false)
        .general_autofill_enabled(false).data_directory(storage.webview())
        .on_download(move |view,event| {
            let failed = || {let _=view.eval("window.dispatchEvent(new Event('d4-export-failed'))");};
            match event {
                DownloadEvent::Requested{url,destination} => {
                    let port=view.app_handle().state::<Desktop>().port.load(Ordering::Acquire);
                    let prefix=format!("http://127.0.0.1:{port}/");
                    // Trend charts use data URLs. Other exports are local Blob URLs.
                    let image = (url.as_str().starts_with("data:image/png;") && destination.extension().is_some_and(|e|e=="png"))
                        || (url.as_str().starts_with("data:image/svg+xml;") && destination.extension().is_some_and(|e|e=="svg"));
                    if port==0 || !(image || url.as_str().starts_with(&format!("blob:{prefix}")) || url.as_str().starts_with(&prefix)) {
                        failed();
                        return false;
                    }
                    let Some(path)=locations::export_path(&exports,destination) else {
                        failed();
                        return false;
                    };
                    *destination=path;
                }
                DownloadEvent::Finished{success:false,..} => failed(),
                DownloadEvent::Finished{success:true,url,..} => {
                    // Correlate an editor save with its own blob, never with a parallel CSV export.
                    let id = url.as_str().rsplit('/').next().unwrap_or("").replace('-', "").to_ascii_lowercase();
                    let safe = if url.scheme()=="blob" && valid_window_id(&id) { &id } else { "" };
                    let _=view.eval(format!("window.dispatchEvent(new CustomEvent('d4-export-saved',{{detail:'{safe}'}}))"));
                }
                _ => ()
            }
            true
        })
        .on_navigation(move |url| {
            allowed_navigation(url, port.load(Ordering::Acquire))
        })
        .on_new_window(|_,_| NewWindowResponse::Deny)
        .initialization_script(format!("if (window.top === window && location.hostname === '127.0.0.1') {{ window.__d4Launch = '{token}'; window.__d4Window = '{id}'; window.__d4Platform = '{}'; window.__d4Version = '{}'; }}", env::consts::OS, env!("CARGO_PKG_VERSION")))
        .build()
}

fn valid_window_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn workspace_action(app: &AppHandle, token: &str, action: &str, id: &str) {
    let state = app.state::<Desktop>();
    if matches!(action, "dirty" | "clean") && (valid_window_id(id) || id == "main") {
        let label = if id == "main" {
            id.to_owned()
        } else {
            format!("workspace-{id}")
        };
        if app.get_webview_window(&label).is_some() {
            let mut dirty = state.dirty_windows.lock().unwrap();
            if action == "dirty" {
                dirty.insert(label);
            } else {
                dirty.remove(&label);
            }
        }
        return;
    }
    if !valid_window_id(id) || state.port.load(Ordering::Acquire) == 0 {
        return;
    }
    if action == "open" {
        if state.extra_windows.fetch_add(1, Ordering::AcqRel) >= 8 {
            state.extra_windows.fetch_sub(1, Ordering::AcqRel);
            return;
        }
        let app = app.clone();
        let token = token.to_owned();
        let id = id.to_owned();
        // Creating WebView2 synchronously on the UI thread can deadlock on Windows.
        thread::spawn(move || {
            let storage = app.state::<locations::Storage>();
            let state = app.state::<Desktop>();
            if state.closing.load(Ordering::Acquire) {
                return;
            }
            let Ok(window) = workbench_window(&app, &storage, &token, &id) else {
                state.extra_windows.fetch_sub(1, Ordering::AcqRel);
                return;
            };
            let handle = app.clone();
            let label = window.label().to_owned();
            window.on_window_event(move |event| {
                let state = handle.state::<Desktop>();
                match event {
                    WindowEvent::Destroyed => {
                        state.dirty_windows.lock().unwrap().remove(&label);
                        state.extra_windows.fetch_sub(1, Ordering::AcqRel);
                    }
                    WindowEvent::CloseRequested { api, .. }
                        if !state.closing.load(Ordering::Acquire) =>
                    {
                        if let Some(view) = handle.get_webview_window(&label) {
                            if view
                                .eval("window.dispatchEvent(new Event('d4-request-close'))")
                                .is_ok()
                            {
                                api.prevent_close();
                            }
                        }
                    }
                    _ => {}
                }
            });
        });
        return;
    }
    let Some(window) = app.get_webview_window(&format!("workspace-{id}")) else {
        return;
    };
    match action {
        "close" => {
            let _ = window.destroy();
        }
        "minimize" => {
            let _ = window.minimize();
        }
        "maximize" if window.is_maximized().unwrap_or(false) => {
            let _ = window.unmaximize();
        }
        "maximize" => {
            let _ = window.maximize();
        }
        "drag" => {
            let _ = window.start_dragging();
        }
        _ => {}
    }
}

fn launch(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let dir = data_dir();
    #[cfg(target_os = "macos")]
    match macos::lock_profile(&dir) {
        Ok(file) => *app.state::<Desktop>().lock.lock().unwrap() = Some(file),
        Err(reason) => {
            setup::warn(reason);
            app.handle().exit(1);
            return Ok(());
        }
    }
    let storage = match load_storage(&dir) {
        Ok(storage) => storage,
        Err(reason) => {
            setup::warn(&reason);
            app.handle().exit(1);
            return Ok(());
        }
    };
    app.manage(storage.clone());
    let token = runtime::secret()?;
    let window = workbench_window(app.handle(), &storage, &token, "")?;
    let app_handle = app.handle().clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(true) = event {
            notifications::clear_attention(&app_handle);
        }
        if let WindowEvent::CloseRequested { api, .. } = event {
            if !app_handle
                .state::<Desktop>()
                .closing
                .load(Ordering::Acquire)
            {
                api.prevent_close();
                command(&app_handle, "hide");
            }
        }
    });
    #[cfg(target_os = "macos")]
    macos::install_menu(app)?;
    #[cfg(windows)]
    TrayIconBuilder::with_id("workbench")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip(notifications::TRAY_TITLE)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                tray_click(tray.app_handle(), button, position.x, position.y);
            }
        })
        .build(app)?;
    let handle = app.handle().clone();
    #[cfg(target_os = "macos")]
    let root = app.path().resource_dir()?.join("runtime");
    #[cfg(windows)]
    let root = env::current_exe()?
        .parent()
        .ok_or("Cannot locate runtime")?
        .join("runtime");
    thread::spawn(move || {
        let receiver = handle.clone();
        let window_token = token.clone();
        let result = runtime::Runtime::launch(root, &dir, &storage, &token, move |msg| {
            let state = receiver.state::<Desktop>();
            if state.closing.load(Ordering::Acquire) {
                return;
            }
            if let Some(port) = msg["port"].as_u64().filter(|p| (1..=65535).contains(p)) {
                if state
                    .port
                    .compare_exchange(0, port as u16, Ordering::AcqRel, Ordering::Acquire)
                    .is_err()
                {
                    return;
                }
                if let Some(win) = receiver.get_webview_window("main") {
                    let _ = win.navigate(format!("http://127.0.0.1:{port}/").parse().unwrap());
                }
            } else if let Some(status) = msg["taskFinished"].as_str() {
                notifications::task_finished(&receiver, status);
            } else if msg["mcpPending"].as_bool() == Some(true) {
                notifications::mcp_pending(&receiver);
            } else if let Some(action) = msg["action"].as_str() {
                if let Some((name, id)) = action.split_once(':') {
                    workspace_action(&receiver, &window_token, name, id);
                } else {
                    command(&receiver, action);
                }
            } else if msg.get("error").is_some() {
                report_failure(&receiver);
            }
        });
        match result {
            Ok(runtime) => {
                let state = handle.state::<Desktop>();
                let mut child = state.child.lock().unwrap();
                if state.closing.load(Ordering::Acquire) {
                    drop(child);
                    let mut runtime = runtime;
                    runtime.stop();
                } else {
                    *child = Some(runtime);
                }
            }
            Err(_) => report_failure(&handle),
        }
    });
    Ok(())
}

fn load_storage(home: &std::path::Path) -> Result<locations::Storage, String> {
    let mut cfg = locations::Config::read(home)?;
    match cfg.activate(home, &setup::program()) {
        Ok(storage) => Ok(storage),
        Err(error) => {
            cfg.discard_pending(home)?;
            let old = cfg.activate(home, &setup::program())?;
            setup::warn(&format!(
                "{error}\n本次继续使用原位置。请在应用菜单的「存储位置」中重新选择。"
            ));
            Ok(old)
        }
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    macos::private_files();
    #[cfg(windows)]
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--check-install")) {
        std::process::exit(if setup::silent_check().is_ok() { 0 } else { 1 });
    }
    #[cfg(windows)]
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--installer")) {
        return setup::run();
    }
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| restore(app)));
    builder
        .manage(Desktop::default())
        .invoke_handler(tauri::generate_handler![
            shell_action,
            setup::location_info,
            setup::save_locations,
            setup::browse_location,
            setup::cancel_locations
        ])
        .setup(launch)
        .build(tauri::generate_context!())
        .expect("D4t4gent")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => stop(app),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => restore(app),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                api.prevent_exit();
                macos::request_quit(app);
            }
            _ => (),
        });
}

#[cfg(test)]
mod navigation_tests {
    use super::*;

    #[test]
    fn only_packaged_boot_or_exact_live_origin_can_navigate() {
        let boot = format!("{SHELL_ORIGIN}/index.html#failed").parse().unwrap();
        assert!(allowed_navigation(&boot, 0));
        assert!(!allowed_navigation(&boot, 1234));
        let home = "http://127.0.0.1:1234/".parse().unwrap();
        assert!(allowed_navigation(&home, 1234));
        assert!(!allowed_navigation(&home, 0));
        for value in [
            "http://127.0.0.1:1235/",
            "http://127.0.0.1:1234/api/",
            "http://user@127.0.0.1:1234/",
            "https://127.0.0.1:1234/",
            "http://127.0.0.1:1234/?redirect=test",
            "tauri://localhost/setup.html",
            "http://tauri.localhost/setup.html",
            "tauri://localhost.evil.test/",
            "https://tauri.localhost/index.html",
        ] {
            let url = value.parse().unwrap();
            assert!(!allowed_navigation(&url, 0), "{value}");
            assert!(!allowed_navigation(&url, 1234), "{value}");
        }
    }
}
