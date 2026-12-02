use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use global_hotkey::hotkey::{Code, HotKey, Modifiers};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use keyring::{Entry, Error as KeyringError};
use serde::Serialize;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{AppHandle, Manager};

const KEYCHAIN_SERVICE: &str = "motely.desktop";

#[derive(Debug, Clone, Serialize)]
pub struct DesktopInfo {
    pub os: String,
    pub version: String,
    pub shortcut: String,
    pub shortcut_registered: bool,
}

#[derive(Default)]
struct DesktopState {
    shortcut_registered: Arc<AtomicBool>,
}

fn validate_account(account: &str) -> Result<String, String> {
    let trimmed = account.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("无效的钥匙串账号标识".into());
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
fn keychain_set(account: String, secret: String) -> Result<(), String> {
    let acc = validate_account(&account)?;
    let entry = Entry::new(KEYCHAIN_SERVICE, &acc).map_err(|e| format!("打开系统钥匙串失败: {e}"))?;
    entry
        .set_password(&secret)
        .map_err(|e| format!("写入系统钥匙串失败: {e}"))
}

#[tauri::command]
fn keychain_get(account: String) -> Result<Option<String>, String> {
    let acc = validate_account(&account)?;
    let entry = Entry::new(KEYCHAIN_SERVICE, &acc).map_err(|e| format!("打开系统钥匙串失败: {e}"))?;
    match entry.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取系统钥匙串失败: {e}")),
    }
}

#[tauri::command]
fn keychain_delete(account: String) -> Result<(), String> {
    let acc = validate_account(&account)?;
    let entry = Entry::new(KEYCHAIN_SERVICE, &acc).map_err(|e| format!("打开系统钥匙串失败: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除系统钥匙串条目失败: {e}")),
    }
}

#[tauri::command]
fn get_desktop_info(state: tauri::State<'_, DesktopState>) -> DesktopInfo {
    DesktopInfo {
        os: std::env::consts::OS.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        shortcut: "Alt+Space".to_string(),
        shortcut_registered: state.shortcut_registered.load(Ordering::Relaxed),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn trigger_quick_capture(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = win.eval("window.dispatchEvent(new CustomEvent('motely:quick-capture'))");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shortcut_flag = Arc::new(AtomicBool::new(false));
    let setup_flag = shortcut_flag.clone();

    tauri::Builder::default()
        .manage(DesktopState {
            shortcut_registered: shortcut_flag,
        })
        .setup(move |app| {
            let _ = (&app, &setup_flag);
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                // 仅在桌面端注册全局快捷键 Alt+Space（macOS 上对应 ⌥Space）；若冲突被系统占用则降级为普通窗口运行
                if let Ok(manager) = GlobalHotKeyManager::new() {
                    let hotkey = HotKey::new(Some(Modifiers::ALT), Code::Space);
                    let hk_id = hotkey.id();
                    if manager.register(hotkey).is_ok() {
                        setup_flag.store(true, Ordering::Relaxed);
                        // 保持管理器存活直至应用退出，避免析构注销热键
                        app.manage(manager);

                        let handle = app.handle().clone();
                        let rx = GlobalHotKeyEvent::receiver().clone();
                        std::thread::spawn(move || {
                            while let Ok(ev) = rx.recv() {
                                if ev.id == hk_id && ev.state == HotKeyState::Pressed {
                                    trigger_quick_capture(&handle);
                                }
                            }
                        });
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            keychain_set,
            keychain_get,
            keychain_delete,
            get_desktop_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running Motely desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_info_and_account_validation() {
        let info = DesktopInfo {
            os: "macos".into(),
            version: "0.1.0".into(),
            shortcut: "Alt+Space".into(),
            shortcut_registered: true,
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("Alt+Space"));
        assert_eq!(validate_account(" vault-master ").unwrap(), "vault-master");
        assert!(validate_account("   ").is_err());
        assert_eq!(KEYCHAIN_SERVICE, "motely.desktop");
    }
}
