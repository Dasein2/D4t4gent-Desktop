use super::*;
use std::{fs, time::Duration};

#[test]
fn tray_theme_accepts_only_known_values() {
    let dir = env::temp_dir().join(runtime::secret().unwrap());
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("desktop.json");
    assert_eq!(tray_theme(&dir), "");
    for (value, expected) in [("dark", "dark"), ("light", "light"), ("other", "")] {
        fs::write(
            &file,
            serde_json::json!({"data-agent-theme":value}).to_string(),
        )
        .unwrap();
        assert_eq!(tray_theme(&dir), expected);
    }
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
}

// Exercise the production click handlers and the real WebView2 popup. No running
// workbench, database, OS taskbar automation or production test switch required.
// This opt-in test uses an isolated LOCALAPPDATA supplied by the test launcher.
#[test]
#[ignore = "Requires an interactive Windows desktop and an isolated profile"]
fn tray_webview() {
    let root = data_dir();
    assert!(root.parent().unwrap().join("tray-test.marker").is_file());
    let restored_by_menu = Arc::new(AtomicBool::new(false));
    let restored_flag = restored_by_menu.clone();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(Desktop::default())
        .manage(locations::Storage::defaults(&root))
        .invoke_handler(tauri::generate_handler![shell_action])
        .setup(move |app| {
            let window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("D4t4gent · Windows test")
                    .data_directory(locations::Storage::defaults(&root).webview())
                    .inner_size(460., 310.)
                    .visible(false)
                    .decorations(false)
                    .build()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let manual = env::var_os("D4_TEST_TRAY_MANUAL").is_some();
                let check = || -> Option<()> {
                    tray_click(&handle, MouseButton::Left, 0., 0.);
                    thread::sleep(Duration::from_millis(350));
                    if !window.is_visible().ok()? {
                        return None;
                    }
                    command(&handle, "hide");
                    thread::sleep(Duration::from_millis(300));
                    if window.is_visible().ok()? {
                        return None;
                    }
                    println!("PASS left-click restore and hide");
                    let area = window.current_monitor().ok()??;
                    let area = area.work_area();
                    let x = f64::from(area.position.x) + f64::from(area.size.width) - 12.;
                    let y = f64::from(area.position.y) + f64::from(area.size.height);
                    tray_click(&handle, MouseButton::Right, x, y);
                    let mut restored = false;
                    for _ in 0..100 {
                        thread::sleep(Duration::from_millis(100));
                        if let Some(menu) = handle.get_webview_window("tray") {
                            if !menu.is_visible().ok()? {
                                continue;
                            }
                            thread::sleep(Duration::from_millis(500));
                            if !menu.is_visible().ok()? {
                                println!("Menu disappeared after the first focus change");
                                return None;
                            }
                            let pos = menu.outer_position().ok()?;
                            let size = menu.outer_size().ok()?;
                            println!("Popup {pos:?}, size {size:?}, work area {area:?}");
                            if pos.x < area.position.x
                                || pos.y < area.position.y
                                || pos.x + size.width as i32
                                    > area.position.x + area.size.width as i32
                                || pos.y + size.height as i32
                                    > area.position.y + area.size.height as i32
                            {
                                return None;
                            }
                            println!("PASS right-click popup visible and inside monitor");
                            if restored {
                                if !manual {
                                    menu.eval(
                                        "document.querySelector('[data-action=quit]').click()",
                                    )
                                    .ok()?;
                                }
                                return Some(());
                            }
                            // Click through production HTML and IPC, not command() directly.
                            if !manual {
                                menu.eval(
                                    "document.querySelector('[data-action=restore]').click()",
                                )
                                .ok()?;
                            }
                            for _ in 0..if manual { 1200 } else { 50 } {
                                thread::sleep(Duration::from_millis(100));
                                if window.is_visible().ok()? && !menu.is_visible().ok()? {
                                    restored = true;
                                    break;
                                }
                            }
                            if !restored {
                                return None;
                            }
                            println!("PASS popup button restored workbench and closed menu");
                            restored_flag.store(true, Ordering::Release);
                            command(&handle, "hide");
                            thread::sleep(Duration::from_millis(300));
                            if window.is_visible().ok()? {
                                return None;
                            }
                            tray_click(&handle, MouseButton::Right, x, y);
                        }
                    }
                    None
                };
                if check().is_none() {
                    handle.exit(1);
                    return;
                }
                // Only the popup's Quit handler should terminate the event loop.
                let wait = if manual { 120 } else { 10 };
                thread::sleep(Duration::from_secs(wait));
                handle.exit(2);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap();
    let quit_requested = Arc::new(AtomicBool::new(false));
    let observed = quit_requested.clone();
    let code = app.run_return(move |app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            observed.store(
                app.state::<Desktop>().closing.load(Ordering::Acquire),
                Ordering::Release,
            );
        }
    });
    assert_eq!(code, 0);
    assert!(
        restored_by_menu.load(Ordering::Acquire),
        "Restore did not reopen the workbench"
    );
    assert!(
        quit_requested.load(Ordering::Acquire),
        "Quit did not run through the application shutdown handler"
    );
}
