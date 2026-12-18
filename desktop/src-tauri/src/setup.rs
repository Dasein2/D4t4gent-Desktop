use std::{env, fs, path::PathBuf, thread, time::Duration};
use tauri::{
    webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

fn signal(name: &str) -> PathBuf {
    env::current_exe().unwrap().parent().unwrap().join(name)
}

#[tauri::command]
fn install_action(window: WebviewWindow, action: String) {
    if window.label() != "installer" {
        return;
    }
    match action.as_str() {
        "accept" => {
            let _ = fs::write(signal("accept.flag"), b"ok");
        }
        "cancel" if !signal("accept.flag").exists() || signal("error.flag").exists() => {
            let _ = fs::write(signal("cancel.flag"), b"cancel");
            window.app_handle().exit(0);
        }
        _ => {}
    }
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![install_action])
        .setup(|app| {
            let window =
                WebviewWindowBuilder::new(app, "installer", WebviewUrl::App("setup.html".into()))
                    .title("安装 D4t4gent")
                    .decorations(false)
                    .resizable(false)
                    .inner_size(502., 340.)
                    .center()
                    .devtools(false)
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_navigation(|url| url.host_str() == Some("tauri.localhost"))
                    .build()?;
            window.on_window_event(|event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if !signal("accept.flag").exists() || signal("error.flag").exists() {
                        let _ = fs::write(signal("cancel.flag"), b"cancel");
                    } else {
                        api.prevent_close();
                    }
                }
            });
            thread::spawn(move || {
                for _ in 0..3600 {
                    if signal("done.flag").exists() {
                        window.app_handle().exit(0);
                        return;
                    }
                    if signal("error.flag").exists() {
                        let _ = window.eval("window.installFailed?.()");
                    }
                    thread::sleep(Duration::from_millis(200));
                }
                window.app_handle().exit(0);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("setup");
}
