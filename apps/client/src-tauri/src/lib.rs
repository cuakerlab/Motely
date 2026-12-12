mod drop_transfer;
mod net;
mod updater;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use arboard::Clipboard;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use global_hotkey::hotkey::{Code, HotKey, Modifiers};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use keyring::{Entry, Error as KeyringError};
use serde::Serialize;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

/// Keeps a registered hotkey manager alive on the thread that created it.
///
/// `App::manage` requires `Send + Sync`. On Windows, `GlobalHotKeyManager` owns
/// an HWND (`*mut c_void`) and implements neither, which failed
/// `build-windows-client` (`error[E0277]` at `app.manage(manager)`). After
/// `register` nothing calls the manager again; it only has to outlive setup so
/// `Drop` does not unregister Alt+Space. Hotkey events arrive on
/// `GlobalHotKeyEvent::receiver`, which is `Send`. global-hotkey also requires
/// the manager to be created on the Win32 / macOS event-loop thread, so a
/// thread-local on Tauri's main thread is the right place to retain it.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn retain_hotkey_manager(manager: GlobalHotKeyManager) {
    thread_local! {
        static HOTKEY_MANAGER: std::cell::RefCell<Option<GlobalHotKeyManager>> =
            std::cell::RefCell::new(None);
    }
    HOTKEY_MANAGER.with(|slot| {
        *slot.borrow_mut() = Some(manager);
    });
}

pub const KEYCHAIN_SERVICE: &str = "space.aiepoch.motely";
const LEGACY_KEYCHAIN_SERVICE: &str = "motely.desktop";

#[derive(Debug, Clone, Serialize)]
pub struct DesktopInfo {
    pub os: String,
    pub version: String,
    pub shortcut: String,
    pub shortcut_registered: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlatformInfo {
    pub runtime: String,
    pub os: String,
    pub arch: String,
    pub version: String,
    pub is_mobile: bool,
    pub shortcut: String,
    pub shortcut_registered: bool,
    pub asset_origin: String,
    pub server_url: Option<String>,
    pub has_session: bool,
    pub close_behavior: String,
    pub session_persistence: String,
}

pub struct ClientState {
    pub shortcut_registered: Arc<AtomicBool>,
    pub quitting: Arc<AtomicBool>,
    pub updating: Arc<AtomicBool>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub pending_update: tauri::async_runtime::Mutex<Option<tauri_plugin_updater::Update>>,
    pub config_dir: Arc<RwLock<Option<std::path::PathBuf>>>,
    pub close_behavior: Arc<RwLock<String>>,
    pub session_persistence: Arc<RwLock<String>>,
    pub server_url: Arc<RwLock<Option<String>>>,
    pub session_token: Arc<RwLock<Option<String>>>,
    pub http: reqwest::Client,
    pub device_name: String,
    /// 已被用户取消的传输 ID（用于中断进行中的分片上传）
    pub upload_cancels: Arc<RwLock<std::collections::HashSet<String>>>,
    /// 取消广播通道：唤醒正在等待中的上传任务，立即中断在途请求
    pub upload_cancel_tx: tokio::sync::broadcast::Sender<String>,
}

fn validate_account(account: &str) -> Result<String, String> {
    let trimmed = account.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("无效的钥匙串账号标识".into());
    }
    Ok(trimmed.to_string())
}

pub(crate) fn keychain_set_internal(account: &str, secret: &str) -> Result<(), String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (account, secret);
        return Err("移动端暂未接入系统钥匙串，保险库主密语不会保存在本机。".into());
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let acc = validate_account(account)?;
    let entry =
        Entry::new(KEYCHAIN_SERVICE, &acc).map_err(|e| format!("打开系统钥匙串失败: {e}"))?;
    entry
        .set_password(secret)
        .map_err(|e| format!("写入系统钥匙串失败: {e}"))
    }
}

pub(crate) fn keychain_get_internal(account: &str) -> Result<Option<String>, String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = account;
        return Ok(None);
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let acc = validate_account(account)?;
    let entry =
        Entry::new(KEYCHAIN_SERVICE, &acc).map_err(|e| format!("打开系统钥匙串失败: {e}"))?;
    match entry.get_password() {
        Ok(pw) => return Ok(Some(pw)),
        Err(KeyringError::NoEntry) => {}
        Err(e) => return Err(format!("读取系统钥匙串失败: {e}")),
    }

    // 兼容读取旧服务标识（motely.desktop）中已保存的条目
    if let Ok(legacy) = Entry::new(LEGACY_KEYCHAIN_SERVICE, &acc) {
        if let Ok(pw) = legacy.get_password() {
            return Ok(Some(pw));
        }
    }
    Ok(None)
    }
}

pub(crate) fn keychain_delete_internal(account: &str) -> Result<(), String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = account;
        return Ok(());
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let acc = validate_account(account)?;
    let entry =
        Entry::new(KEYCHAIN_SERVICE, &acc).map_err(|e| format!("打开系统钥匙串失败: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => {}
        Err(e) => return Err(format!("删除系统钥匙串条目失败: {e}")),
    }
    if let Ok(legacy) = Entry::new(LEGACY_KEYCHAIN_SERVICE, &acc) {
        let _ = legacy.delete_credential();
    }
    Ok(())
    }
}

#[tauri::command]
fn keychain_set(account: String, secret: String) -> Result<(), String> {
    keychain_set_internal(&account, &secret)
}

#[tauri::command]
fn keychain_get(account: String) -> Result<Option<String>, String> {
    keychain_get_internal(&account)
}

#[tauri::command]
fn keychain_delete(account: String) -> Result<(), String> {
    keychain_delete_internal(&account)
}

#[tauri::command]
fn get_desktop_info(state: tauri::State<'_, ClientState>) -> DesktopInfo {
    DesktopInfo {
        os: std::env::consts::OS.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        shortcut: "Alt+Space".to_string(),
        shortcut_registered: state.shortcut_registered.load(Ordering::Relaxed),
    }
}

fn asset_origin_for_current_os() -> &'static str {
    if cfg!(any(target_os = "windows", target_os = "android")) {
        "http://motely-asset.localhost"
    } else {
        "motely-asset://localhost"
    }
}

#[tauri::command]
fn get_platform_info(state: tauri::State<'_, ClientState>) -> PlatformInfo {
    let is_mobile = cfg!(any(target_os = "android", target_os = "ios"));
    let server_url = state.server_url.read().ok().and_then(|g| g.clone());
    let has_session = state
        .session_token
        .read()
        .ok()
        .map(|g| g.is_some())
        .unwrap_or(false);
    let close_behavior = state
        .close_behavior
        .read()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| "ask".to_string());
    let session_persistence = state
        .session_persistence
        .read()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| "encrypted_disk".to_string());
    PlatformInfo {
        runtime: "tauri".to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        is_mobile,
        shortcut: if is_mobile {
            String::new()
        } else {
            "Alt+Space".to_string()
        },
        shortcut_registered: state.shortcut_registered.load(Ordering::Relaxed),
        asset_origin: asset_origin_for_current_os().to_string(),
        server_url,
        has_session,
        close_behavior,
        session_persistence,
    }
}

#[tauri::command]
fn copy_secret_with_ttl(text: String, ttl_secs: u64) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let mut cb = Clipboard::new().map_err(|e| format!("打开系统剪贴板失败: {e}"))?;
        cb.set_text(text.clone())
            .map_err(|e| format!("写入系统剪贴板失败: {e}"))?;

        if ttl_secs > 0 {
            let expected = text;
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(ttl_secs));
                if let Ok(mut cb2) = Clipboard::new() {
                    if cb2.get_text().ok().as_deref() == Some(expected.as_str()) {
                        let _ = cb2.set_text(String::new());
                    }
                }
            });
        }
        Ok(())
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (text, ttl_secs);
        Err("移动端剪贴板由 WebView 原生逻辑处理".into())
    }
}

#[tauri::command]
fn start_window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        window
            .start_dragging()
            .map_err(|e| format!("窗口拖动失败: {e}"))?;
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = window;
    Ok(())
}

#[tauri::command]
fn toggle_window_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let maximized = window
            .is_maximized()
            .map_err(|e| format!("读取窗口最大化状态失败: {e}"))?;
        if maximized {
            window
                .unmaximize()
                .map_err(|e| format!("还原窗口失败: {e}"))?;
        } else {
            window
                .maximize()
                .map_err(|e| format!("最大化窗口失败: {e}"))?;
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = window;
    Ok(())
}

#[tauri::command]
fn hide_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        window
            .hide()
            .map_err(|e| format!("隐藏主窗口失败: {e}"))?;
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = window;
    Ok(())
}

#[tauri::command]
fn quit_app(app: AppHandle, state: tauri::State<'_, ClientState>) {
    state.quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn detect_initial_is_en() -> bool {
    let raw = std::env::var("LC_ALL")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("LANG").ok())
        .unwrap_or_else(|| "zh_CN".to_string())
        .to_lowercase();
    !raw.is_empty() && !raw.starts_with("zh") && !raw.starts_with('c')
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn build_desktop_menu(
    app: &AppHandle,
    is_en: bool,
) -> Result<tauri::menu::Menu<tauri::Wry>, Box<dyn std::error::Error>> {
    let quick_item = MenuItemBuilder::with_id(
        "quick_capture",
        if is_en { "Quick Capture" } else { "快速速记" },
    )
    .accelerator("Alt+Space")
    .build(app)?;
    let switch_srv = MenuItemBuilder::with_id(
        "switch_server",
        if is_en { "Switch Server…" } else { "切换服务器…" },
    )
    .build(app)?;
    let check_upd = MenuItemBuilder::with_id(
        "check_update",
        if is_en { "Check for Updates…" } else { "检查更新…" },
    )
    .build(app)?;
    let quit_item = MenuItemBuilder::with_id(
        "quit",
        if is_en { "Quit Motely" } else { "退出 Motely" },
    )
    .accelerator("CmdOrCtrl+Q")
    .build(app)?;

    #[cfg(target_os = "macos")]
    let app_submenu = SubmenuBuilder::new(app, "Motely")
        .item(&PredefinedMenuItem::about(
            app,
            Some(if is_en { "About Motely" } else { "关于 Motely · 私笺" }),
            None,
        )?)
        .item(&check_upd)
        .separator()
        .item(&PredefinedMenuItem::hide(
            app,
            Some(if is_en { "Hide Motely" } else { "隐藏 Motely" }),
        )?)
        .item(&PredefinedMenuItem::hide_others(
            app,
            Some(if is_en { "Hide Others" } else { "隐藏其他" }),
        )?)
        .item(&PredefinedMenuItem::show_all(
            app,
            Some(if is_en { "Show All" } else { "显示全部" }),
        )?)
        .separator()
        .item(&quit_item)
        .build()?;

    let file_title = if is_en { "File" } else { "文件" };
    let close_title = if is_en { "Close Window" } else { "关闭窗口" };

    #[cfg(not(target_os = "macos"))]
    let file_submenu = SubmenuBuilder::new(app, file_title)
        .item(&quick_item)
        .item(&switch_srv)
        .item(&check_upd)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some(close_title))?)
        .build()?;

    #[cfg(target_os = "macos")]
    let file_submenu = SubmenuBuilder::new(app, file_title)
        .item(&quick_item)
        .item(&switch_srv)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some(close_title))?)
        .build()?;

    // macOS WKWebView 必须注册原生 Edit 菜单，否则 ⌘C/⌘V/⌘X/⌘A/⌘Z 快捷键不生效
    let edit_submenu = SubmenuBuilder::new(app, if is_en { "Edit" } else { "编辑" })
        .item(&PredefinedMenuItem::undo(app, Some(if is_en { "Undo" } else { "撤销" }))?)
        .item(&PredefinedMenuItem::redo(app, Some(if is_en { "Redo" } else { "重做" }))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(if is_en { "Cut" } else { "剪切" }))?)
        .item(&PredefinedMenuItem::copy(app, Some(if is_en { "Copy" } else { "复制" }))?)
        .item(&PredefinedMenuItem::paste(app, Some(if is_en { "Paste" } else { "粘贴" }))?)
        .item(&PredefinedMenuItem::select_all(
            app,
            Some(if is_en { "Select All" } else { "全选" }),
        )?)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, if is_en { "Window" } else { "窗口" })
        .item(&PredefinedMenuItem::minimize(
            app,
            Some(if is_en { "Minimize" } else { "最小化" }),
        )?)
        .item(&PredefinedMenuItem::maximize(
            app,
            Some(if is_en { "Zoom" } else { "缩放" }),
        )?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(
            app,
            Some(if is_en { "Enter Full Screen" } else { "全屏" }),
        )?)
        .build()?;

    let mut menu_builder = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    {
        menu_builder = menu_builder.item(&app_submenu);
    }
    Ok(menu_builder
        .item(&file_submenu)
        .item(&edit_submenu)
        .item(&window_submenu)
        .build()?)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn build_tray_menu(
    app: &AppHandle,
    is_en: bool,
) -> Result<tauri::menu::Menu<tauri::Wry>, Box<dyn std::error::Error>> {
    let tray_show = MenuItemBuilder::with_id(
        "tray_show",
        if is_en { "Show Main Window" } else { "显示主窗口" },
    )
    .build(app)?;
    let tray_quick = MenuItemBuilder::with_id(
        "tray_quick",
        if is_en { "Quick Capture (⌥Space)" } else { "快速速记 (⌥Space)" },
    )
    .build(app)?;
    let tray_lock = MenuItemBuilder::with_id(
        "tray_lock",
        if is_en { "Lock Password Vault" } else { "锁定密码保险库" },
    )
    .build(app)?;
    let tray_check_upd = MenuItemBuilder::with_id(
        "tray_check_update",
        if is_en { "Check for Updates…" } else { "检查更新…" },
    )
    .build(app)?;
    let tray_quit = MenuItemBuilder::with_id(
        "tray_quit",
        if is_en { "Quit Motely" } else { "退出 Motely" },
    )
    .build(app)?;

    Ok(MenuBuilder::new(app)
        .items(&[&tray_show, &tray_quick, &tray_lock, &tray_check_upd])
        .separator()
        .item(&tray_quit)
        .build()?)
}

#[tauri::command]
fn set_app_locale(app: AppHandle, locale: String) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let is_en = !locale.to_lowercase().starts_with("zh");
        let menu = build_desktop_menu(&app, is_en).map_err(|e| e.to_string())?;
        app.set_menu(menu).map_err(|e| e.to_string())?;
        if let Some(tray) = app.tray_by_id("main-tray") {
            let tray_menu = build_tray_menu(&app, is_en).map_err(|e| e.to_string())?;
            tray.set_menu(Some(tray_menu)).map_err(|e| e.to_string())?;
            let _ = tray.set_tooltip(Some(if is_en { "Motely" } else { "Motely · 私笺" }));
        }
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_title(if is_en { "Motely" } else { "Motely · 私笺" });
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = (app, locale);
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn dispatch_frontend_event(app: &AppHandle, event_name: &str) {
    show_main_window(app);
    if let Some(win) = app.get_webview_window("main") {
        let js = format!("window.dispatchEvent(new CustomEvent('{event_name}'))");
        let _ = win.eval(&js);
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn setup_desktop_menu_and_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let is_en = detect_initial_is_en();
    let menu = build_desktop_menu(app, is_en)?;
    app.set_menu(menu)?;

    let tray_menu = build_tray_menu(app, is_en)?;
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&tray_menu)
        .tooltip(if is_en { "Motely" } else { "Motely · 私笺" })
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }
    tray_builder.build(app)?;

    app.on_menu_event(|app_handle, event| match event.id().as_ref() {
        "tray_show" => show_main_window(app_handle),
        "quick_capture" | "tray_quick" => dispatch_frontend_event(app_handle, "motely:quick-capture"),
        "tray_lock" => dispatch_frontend_event(app_handle, "motely:lock-vault"),
        "switch_server" => dispatch_frontend_event(app_handle, "motely:switch-server"),
        "check_update" | "tray_check_update" => {
            dispatch_frontend_event(app_handle, "motely:check-update")
        }
        "quit" | "tray_quit" => {
            let state = app_handle.state::<ClientState>();
            state.quitting.store(true, Ordering::SeqCst);
            app_handle.exit(0);
        }
        _ => {}
    });

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shortcut_flag = Arc::new(AtomicBool::new(false));
    let setup_flag = shortcut_flag.clone();
    let quitting_flag = Arc::new(AtomicBool::new(false));
    let config_dir_lock = Arc::new(RwLock::new(None));
    let close_behavior_lock = Arc::new(RwLock::new("ask".to_string()));
    let session_persistence_lock = Arc::new(RwLock::new("encrypted_disk".to_string()));
    let server_url_lock = Arc::new(RwLock::new(None));
    let session_lock = Arc::new(RwLock::new(None));
    let setup_config_dir = config_dir_lock.clone();
    let setup_close_behavior = close_behavior_lock.clone();
    let setup_session_persistence = session_persistence_lock.clone();
    let setup_server_lock = server_url_lock.clone();
    let setup_session_lock = session_lock.clone();

    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("failed to build reqwest client");

    let (upload_cancel_tx, _upload_cancel_rx) = tokio::sync::broadcast::channel::<String>(64);
    let upload_cancels = Arc::new(RwLock::new(std::collections::HashSet::new()));

    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    let app = builder
        .manage(ClientState {
            shortcut_registered: shortcut_flag,
            quitting: quitting_flag,
            updating: Arc::new(AtomicBool::new(false)),
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            pending_update: tauri::async_runtime::Mutex::new(None),
            config_dir: config_dir_lock,
            close_behavior: close_behavior_lock,
            session_persistence: session_persistence_lock,
            server_url: server_url_lock,
            session_token: session_lock,
            http: http_client,
            device_name: net::detect_device_name(),
            upload_cancels,
            upload_cancel_tx,
        })
        .register_asynchronous_uri_scheme_protocol("motely-asset", |ctx, request, responder| {
            let handle = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let resp = net::handle_asset_protocol(&handle, request).await;
                responder.respond(resp);
            });
        })
        .on_window_event(|window, event| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            match event {
                WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. })
                    if window.label() == "main" =>
                {
                    let str_paths: Vec<String> = paths
                        .iter()
                        .filter(|p| p.is_file())
                        .map(|p| p.to_string_lossy().to_string())
                        .collect();
                    if !str_paths.is_empty() {
                        if let Ok(json) = serde_json::to_string(&str_paths) {
                            if let Some(win) = window.app_handle().get_webview_window("main") {
                                let js = format!(
                                    "window.dispatchEvent(new CustomEvent('motely:native-file-drop', {{ detail: {json} }}))"
                                );
                                let _ = win.eval(&js);
                            }
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let state = window.app_handle().state::<ClientState>();
                    if !state.quitting.load(Ordering::SeqCst) && window.label() == "main" {
                        let behavior = state
                            .close_behavior
                            .read()
                            .ok()
                            .map(|g| g.clone())
                            .unwrap_or_else(|| "ask".to_string());
                        match behavior.as_str() {
                            "background" => {
                                api.prevent_close();
                                let _ = window.hide();
                            }
                            "quit" => {
                                state.quitting.store(true, Ordering::SeqCst);
                                window.app_handle().exit(0);
                            }
                            _ => {
                                api.prevent_close();
                                if let Some(win) = window.app_handle().get_webview_window("main") {
                                    let _ = win.eval(
                                        "window.dispatchEvent(new CustomEvent('motely:close-requested'))",
                                    );
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let _ = (window, event);
        })
        .setup(move |app| {
            let cfg_dir = app.path().app_config_dir().ok();
            if let Ok(mut g) = setup_config_dir.write() {
                *g = cfg_dir.clone();
            }

            let cfg = net::load_client_config(app.handle());
            let initial_close = net::normalize_close_behavior(cfg.close_behavior.as_deref());
            if let Ok(mut g) = setup_close_behavior.write() {
                *g = initial_close;
            }
            let initial_persistence =
                net::normalize_session_persistence(cfg.session_persistence.as_deref());
            if let Ok(mut g) = setup_session_persistence.write() {
                *g = initial_persistence.clone();
            }
            if let Some(url) = cfg.server_url.as_deref() {
                if let Ok(mut g) = setup_server_lock.write() {
                    *g = Some(url.to_string());
                }
                net::preload_session_for_server(
                    cfg_dir.as_deref(),
                    url,
                    &setup_session_lock,
                    &initial_persistence,
                );
            }

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                setup_desktop_menu_and_tray(app.handle())?;

                // 仅在桌面端注册全局快捷键 Alt+Space（macOS 上对应 ⌥Space）；若冲突被系统占用则降级为普通窗口运行
                if let Ok(manager) = GlobalHotKeyManager::new() {
                    let hotkey = HotKey::new(Some(Modifiers::ALT), Code::Space);
                    let hk_id = hotkey.id();
                    if manager.register(hotkey).is_ok() {
                        setup_flag.store(true, Ordering::Relaxed);
                        retain_hotkey_manager(manager);

                        let handle = app.handle().clone();
                        let rx = GlobalHotKeyEvent::receiver().clone();
                        std::thread::spawn(move || {
                            while let Ok(ev) = rx.recv() {
                                if ev.id == hk_id && ev.state == HotKeyState::Pressed {
                                    dispatch_frontend_event(&handle, "motely:quick-capture");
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
            get_desktop_info,
            get_platform_info,
            copy_secret_with_ttl,
            start_window_drag,
            toggle_window_maximize,
            hide_main_window,
            quit_app,
            set_app_locale,
            net::get_server_url,
            net::set_server_url,
            net::set_close_behavior,
            net::set_session_persistence,
            net::clear_session,
            net::probe_server,
            net::native_http_request,
            net::native_upload_multipart,
            net::native_download_bytes,
            net::native_download_and_save,
            net::save_bytes_dialog,
            updater::get_update_settings,
            updater::set_update_settings,
            updater::check_app_update,
            updater::download_and_install_update,
            updater::open_external_url,
            drop_transfer::native_pick_and_upload_drop_files,
            drop_transfer::native_upload_paths_to_drop,
            drop_transfer::native_cancel_upload,
            drop_transfer::native_drop_download_and_save,
            drop_transfer::native_drop_copy_to_clipboard,
            drop_transfer::native_read_clipboard_files,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Motely client application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main_window(app_handle);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_info_and_account_validation() {
        let info = DesktopInfo {
            os: "macos".into(),
            version: "0.1.1".into(),
            shortcut: "Alt+Space".into(),
            shortcut_registered: true,
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("Alt+Space"));
        assert_eq!(validate_account(" vault-master ").unwrap(), "vault-master");
        assert!(validate_account("   ").is_err());
        assert_eq!(KEYCHAIN_SERVICE, "space.aiepoch.motely");
    }

    #[test]
    fn normalize_server_url_and_validate_api_path() {
        assert_eq!(
            net::normalize_server_url(" https://notes.example.com/ ").unwrap(),
            "https://notes.example.com"
        );
        assert_eq!(
            net::normalize_server_url("http://127.0.0.1:8080/sub/").unwrap(),
            "http://127.0.0.1:8080/sub"
        );
        assert!(net::normalize_server_url("notes.example.com").is_err());
        assert!(net::normalize_server_url("ftp://example.com").is_err());
        assert!(net::normalize_server_url("https://example.com/?a=1").is_err());

        assert_eq!(net::validate_api_path("/api/notes").unwrap(), "/api/notes");
        assert_eq!(net::validate_api_path("/a/deadbeef?w=256").unwrap(), "/a/deadbeef?w=256");
        assert!(net::validate_api_path("https://evil.com/api/notes").is_err());
        assert!(net::validate_api_path("//evil.com/api/notes").is_err());
    }

    #[test]
    fn platform_info_serializes_cleanly() {
        let p = PlatformInfo {
            runtime: "tauri".into(),
            os: "macos".into(),
            arch: "aarch64".into(),
            version: "0.1.1".into(),
            is_mobile: false,
            shortcut: "Alt+Space".into(),
            shortcut_registered: true,
            asset_origin: asset_origin_for_current_os().into(),
            server_url: Some("https://notes.example.com".into()),
            has_session: true,
            close_behavior: "background".into(),
            session_persistence: "encrypted_disk".into(),
        };
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains("\"runtime\":\"tauri\""));
        assert!(json.contains("motely-asset://"));
        assert!(json.contains("\"close_behavior\":\"background\""));
        assert!(json.contains("\"session_persistence\":\"encrypted_disk\""));
    }

    #[test]
    fn close_behavior_and_session_store_persist_with_restricted_mode() {
        assert_eq!(net::normalize_close_behavior(None), "ask");
        assert_eq!(net::normalize_close_behavior(Some("background")), "background");
        assert_eq!(net::normalize_close_behavior(Some("quit")), "quit");
        assert_eq!(net::normalize_close_behavior(Some("invalid")), "ask");
        assert_eq!(net::normalize_session_persistence(None), "encrypted_disk");
        assert_eq!(
            net::normalize_session_persistence(Some("memory_only")),
            "memory_only"
        );
        assert_eq!(
            net::normalize_session_persistence(Some("other")),
            "encrypted_disk"
        );

        let tmp = std::env::temp_dir().join(format!(
            "motely_session_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let srv = "https://motely.aiepoch.space";
        let acc = net::session_account_for(srv);

        // 1. 加密落盘：文件不包含明文 token，且具备 0600 权限
        let mut store = std::collections::HashMap::new();
        store.insert(acc.clone(), "tok_secret_123".to_string());
        net::save_session_store(&tmp, &store).unwrap();
        let enc_bytes = std::fs::read(net::session_enc_path(&tmp)).unwrap();
        assert!(!String::from_utf8_lossy(&enc_bytes).contains("tok_secret_123"));
        assert!(!net::session_store_path(&tmp).exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(net::session_enc_path(&tmp))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let lock = Arc::new(RwLock::new(None));
        net::preload_session_for_server(Some(&tmp), srv, &lock, "encrypted_disk");
        assert_eq!(lock.read().unwrap().as_deref(), Some("tok_secret_123"));

        // 2. 兼容迁移旧明文 session-store.json -> 加密 session.enc 并删除明文文件
        net::purge_session_files(&tmp);
        let mut legacy = std::collections::HashMap::new();
        legacy.insert(acc, "tok_legacy_456".to_string());
        std::fs::write(
            net::session_store_path(&tmp),
            serde_json::to_string(&legacy).unwrap(),
        )
        .unwrap();
        let lock2 = Arc::new(RwLock::new(None));
        net::preload_session_for_server(Some(&tmp), srv, &lock2, "encrypted_disk");
        assert_eq!(lock2.read().unwrap().as_deref(), Some("tok_legacy_456"));
        assert!(!net::session_store_path(&tmp).exists());
        assert!(net::session_enc_path(&tmp).exists());

        // 3. 切换为 memory_only 后立即擦除磁盘会话文件且预加载返回 None
        let lock3 = Arc::new(RwLock::new(Some("tok_old".to_string())));
        net::preload_session_for_server(Some(&tmp), srv, &lock3, "memory_only");
        assert!(lock3.read().unwrap().is_none());
        assert!(!net::session_enc_path(&tmp).exists());
        assert!(!net::session_store_path(&tmp).exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sanitize_device_name_and_extract_set_cookie_work() {
        use reqwest::header::{HeaderMap, HeaderValue, SET_COOKIE};

        let cleaned = net::sanitize_ascii_header_value("李的 MacBook·Pro（中文）", "Mac App");
        assert_eq!(cleaned, "MacBook Pro");
        assert!(HeaderValue::from_str(&cleaned).is_ok());

        let fallback = net::sanitize_ascii_header_value("私笺电脑", "Mac App");
        assert_eq!(fallback, "Mac App");

        let dev = net::detect_device_name();
        assert!(HeaderValue::from_str(&dev).is_ok());

        let mut headers = HeaderMap::new();
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("other=1; Path=/"),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("motely_session=; HttpOnly; Max-Age=0"),
        );
        assert_eq!(net::extract_session_from_set_cookies(&headers), None);

        headers.append(
            SET_COOKIE,
            HeaderValue::from_static(
                "motely_session=tok_abc_123; HttpOnly; SameSite=Strict; Path=/; Secure",
            ),
        );
        assert_eq!(
            net::extract_session_from_set_cookies(&headers).as_deref(),
            Some("tok_abc_123")
        );
    }
}
