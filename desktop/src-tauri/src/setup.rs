#[cfg(windows)]
use crate::locations;
use crate::locations::{Config, Storage};
#[cfg(target_os = "macos")]
pub use crate::macos::{confirm_discard_sql, warn};
use std::{env, path::PathBuf, thread};
#[cfg(windows)]
use std::{fs, path::Path, time::Duration};
#[cfg(windows)]
use tauri::WindowEvent;
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
#[cfg(windows)]
use windows::{
    core::{HRESULT, HSTRING},
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::{
            Shell::{
                FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
                FOS_DONTADDTORECENT, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
            },
            WindowsAndMessaging::{
                MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND,
                MB_YESNO,
            },
        },
    },
};

#[cfg(windows)]
pub fn warn(text: &str) {
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(text),
            &HSTRING::from("D4t4gent · 存储位置"),
            MB_OK | MB_ICONWARNING,
        );
    }
}

#[cfg(windows)]
pub fn confirm_discard_sql() -> bool {
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from("有窗口包含尚未保存的 SQL 草稿。放弃这些草稿并退出应用吗？"),
            &HSTRING::from("D4t4gent · 退出应用"),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        ) == IDYES
    }
}

#[cfg(windows)]
fn signal(name: &str) -> PathBuf {
    env::current_exe().unwrap().parent().unwrap().join(name)
}

// NSIS uses UTF-16LE. Never embed selected paths in a command line or script.
#[cfg(windows)]
fn initial(name: &str) -> Result<PathBuf, String> {
    let bytes = fs::read(signal(name)).map_err(|_| "无法读取安装目录。")?;
    let words: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16(words.strip_prefix(&[0xfeff]).unwrap_or(&words))
        .map(PathBuf::from)
        .map_err(|_| "安装路径编码无效。".into())
}

pub fn program() -> PathBuf {
    let exe = env::current_exe().unwrap();
    #[cfg(windows)]
    let depth = 2;
    #[cfg(target_os = "macos")]
    let depth = 3; // D4t4gent.app/Contents/MacOS/D4t4gent
    exe.ancestors()
        .nth(depth)
        .expect("application directory")
        .to_path_buf()
}

fn installer(window: &WebviewWindow) -> Result<bool, String> {
    let url = window.url().map_err(|_| "无法验证窗口。")?;
    if crate::local_document(&url, "/setup.html") {
        match window.label() {
            #[cfg(windows)]
            "installer" => return Ok(true),
            "locations" => return Ok(false),
            _ => (),
        }
    }
    Err("仅允许本地设置窗口执行此操作。".into())
}

#[tauri::command]
pub fn location_info(window: WebviewWindow) -> Result<serde_json::Value, String> {
    let install = installer(&window)?;
    let home = crate::data_dir();
    let cfg = Config::read(&home)?;
    #[cfg(windows)]
    let current = if install {
        initial("initial.txt")?
    } else {
        program()
    };
    #[cfg(windows)]
    let (registered, default_program) = (
        if install {
            initial("registered.txt")?
        } else {
            current.clone()
        },
        locations::default_program(&home),
    );
    #[cfg(target_os = "macos")]
    let (current, registered, default_program) = (program(), program(), program());
    Ok(serde_json::json!({
        "platform":std::env::consts::OS,
        "install":install, "program":current,"version":env!("CARGO_PKG_VERSION"),
        "defaultProgram":default_program,"defaults":Storage::defaults(&home),
        "selected":cfg.selected(&home),"active":cfg.active(&home),
        "registered":registered
    }))
}

// A filesystem-only shell picker on its own STA. The WebView never gets a
// directory listing, a shell handle or a generic filesystem permission.
#[cfg(windows)]
fn choose(owner: isize, start: &Path) -> windows::core::Result<Option<String>> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = (|| {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_DONTADDTORECENT,
            )?;
            if locations::check_path(start, "起始位置", 180).is_ok() {
                if let Some(folder) = start.ancestors().find(|p| p.is_dir()) {
                    if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                        &HSTRING::from(folder.as_os_str()),
                        None,
                    ) {
                        let _ = dialog.SetFolder(&item);
                    }
                }
            }
            if let Err(e) = dialog.Show(Some(HWND(owner as _))) {
                if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                    return Ok(None);
                }
                return Err(e);
            }
            let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let value = path.to_string();
            CoTaskMemFree(Some(path.0.cast()));
            Ok(Some(value?))
        })();
        CoUninitialize();
        result
    }
}

#[tauri::command]
pub async fn browse_location(
    window: WebviewWindow,
    start: PathBuf,
) -> Result<Option<String>, String> {
    installer(&window)?;
    #[cfg(target_os = "macos")]
    {
        // NSOpenPanel, like all AppKit UI, must run on the main thread.
        let (send, recv) = std::sync::mpsc::sync_channel(1);
        window
            .run_on_main_thread(move || {
                let _ = send.send(crate::macos::choose(&start));
            })
            .map_err(|_| "无法打开文件夹选择器。")?;
        tauri::async_runtime::spawn_blocking(move || recv.recv())
            .await
            .map_err(|_| "选择器已关闭。")?
            .map_err(|_| "选择器已关闭。".into())
    }
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|_| "无法定位窗口。")?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || choose(owner, &start))
            .await
            .map_err(|_| "无法打开文件夹选择器。")?
            .map_err(|_| "无法打开文件夹选择器，请直接输入路径。".into())
    }
}

#[cfg(windows)]
fn validate_install(target: &Path, storage: &Storage) -> Result<(), String> {
    let home = crate::data_dir();
    let old = initial("registered.txt")?;
    let registered = (!old.as_os_str().is_empty()).then_some(old.as_path());
    locations::check_program(target, registered, &home)?;
    let cfg = Config::read(&home)?;
    cfg.validate(&home, target, storage)?;
    if let Some(previous) = registered.filter(|p| *p != target) {
        cfg.validate(&home, previous, storage)?;
    }
    Ok(())
}
#[cfg(windows)]
pub fn silent_check() -> Result<(), String> {
    let home = crate::data_dir();
    validate_install(
        &initial("initial.txt")?,
        &Config::read(&home)?.selected(&home),
    )
}

#[tauri::command]
pub fn save_locations(
    window: WebviewWindow,
    target: PathBuf,
    storage: Storage,
) -> Result<(), String> {
    let home = crate::data_dir();
    if !installer(&window)? {
        let cfg = Config::read(&home)?;
        cfg.validate(&home, &program(), &storage)?;
        return cfg.schedule(&home, storage);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = target;
        Err("请在访达中管理应用位置。".into())
    }
    #[cfg(windows)]
    {
        if signal("accept.flag").exists() {
            return Err("安装已开始。".into());
        }
        validate_install(&target, &storage)?;
        let bytes: Vec<u8> = target
            .to_str()
            .unwrap()
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        fs::write(signal("target.txt"), bytes)
            .and_then(|_| fs::write(signal("accept.flag"), b"ok"))
            .map_err(|_| "无法写入安装临时目录。")?;
        thread::spawn(move || {
            // Commit preferences only after NSIS has switched the complete payload.
            for _ in 0..6000 {
                if signal("error.flag").exists() {
                    break;
                }
                if signal("ready.flag").exists() {
                    let result = Config::read(&home).and_then(|cfg| cfg.schedule(&home, storage));
                    let name = if result.is_ok() {
                        "saved.flag"
                    } else {
                        "failed.flag"
                    };
                    let _ = fs::write(signal(name), b"ok");
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
        });
        Ok(())
    }
}

#[tauri::command]
pub fn cancel_locations(window: WebviewWindow) -> Result<(), String> {
    if installer(&window)? {
        #[cfg(windows)]
        if !signal("accept.flag").exists() || signal("error.flag").exists() {
            let _ = fs::write(signal("cancel.flag"), b"cancel");
            window.app_handle().exit(0);
        }
    } else {
        let _ = window.close();
    }
    Ok(())
}

fn build_window(app: &AppHandle, install: bool, cache: PathBuf) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(
        app,
        if install { "installer" } else { "locations" },
        WebviewUrl::App("setup.html".into()),
    )
    .title(if install {
        "安装 D4t4gent"
    } else {
        "存储位置 · D4t4gent"
    })
    .inner_size(650., 554.)
    .min_inner_size(510., 410.)
    .center()
    .devtools(false)
    .data_directory(cache)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .on_navigation(|url| crate::local_document(url, "/setup.html"))
    .build()
}

pub fn open_exports(dir: &std::path::Path) -> bool {
    if crate::locations::check_path(dir, "导出目录", 180).is_err() || !dir.is_dir() {
        return false;
    }
    #[cfg(windows)]
    {
        use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let path = HSTRING::from(dir.as_os_str());
        // SAFETY: the verb and validated directory are live, NUL-terminated strings.
        let result = unsafe {
            ShellExecuteW(
                None,
                windows::core::w!("explore"),
                &path,
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        (result.0 as isize) > 32
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg(dir)
            .status()
            .is_ok_and(|status| status.success())
    }
}

pub fn open(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        if let Some(w) = app.get_webview_window("locations") {
            let _ = w.unminimize();
            let _ = w.set_focus();
            return;
        }
        let cache = app.state::<Storage>().webview();
        if build_window(&app, false, cache).is_err()
            && app.get_webview_window("locations").is_none()
        {
            let _ = app.run_on_main_thread(|| warn("无法打开存储位置，请退出应用后重试。"));
        }
    });
}

#[cfg(windows)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            location_info,
            browse_location,
            save_locations,
            cancel_locations
        ])
        .setup(|app| {
            let window = build_window(app.handle(), true, signal("webview"))?;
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
                let mut failed = false;
                for _ in 0..6300 {
                    if signal("done.flag").exists() {
                        break;
                    }
                    if !failed && signal("error.flag").exists() {
                        failed = true;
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
