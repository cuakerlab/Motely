use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::RngCore;
use reqwest::header::{
    HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_DISPOSITION, CONTENT_TYPE, COOKIE, SET_COOKIE,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use url::Url;

use crate::ClientState;

const MAX_ASSET_CACHE_FILES: usize = 300;
const MAX_SINGLE_ASSET_CACHE_BYTES: usize = 15 * 1024 * 1024;
static CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn asset_cache_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_cache_dir()
        .ok()
        .map(|d| d.join("asset_cache"))
}

fn asset_cache_key(server_url: &str, path_and_query: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{server_url}\0{path_and_query}").as_bytes());
    hex::encode(hasher.finalize())
}

fn atomic_write_cache_file(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let seq = CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("asset");
    let tmp = target.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));
    std::fs::write(&tmp, bytes)?;
    if let Err(err) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

fn read_asset_from_cache_dir(
    dir: &Path,
    server_url: &str,
    path_and_query: &str,
) -> Option<(Vec<u8>, String)> {
    let key = asset_cache_key(server_url, path_and_query);
    let bin_path = dir.join(format!("{key}.bin"));
    let bytes = std::fs::read(&bin_path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    if let Some(expected_sha) = extract_raw_asset_sha(path_and_query) {
        let actual_sha = hex::encode(Sha256::digest(&bytes));
        if actual_sha != expected_sha {
            let _ = std::fs::remove_file(&bin_path);
            let _ = std::fs::remove_file(dir.join(format!("{key}.mime")));
            return None;
        }
    }
    let mime_path = dir.join(format!("{key}.mime"));
    let mime = std::fs::read_to_string(&mime_path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "application/octet-stream".to_string());
    Some((bytes, mime))
}

fn prune_asset_cache_with_limit(dir: &Path, max_files: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut bins: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("bin") {
            continue;
        }
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        bins.push((mtime, path));
    }
    if bins.len() <= max_files {
        return;
    }
    bins.sort_by_key(|(mtime, _)| *mtime);
    let remove_count = bins.len() - max_files;
    for (_, bin_path) in bins.into_iter().take(remove_count) {
        let mime_path = bin_path.with_extension("mime");
        let _ = std::fs::remove_file(&bin_path);
        let _ = std::fs::remove_file(&mime_path);
    }
}

fn prune_asset_cache_if_needed(dir: &Path) {
    prune_asset_cache_with_limit(dir, MAX_ASSET_CACHE_FILES);
}

fn write_asset_to_cache_dir(
    dir: &Path,
    server_url: &str,
    path_and_query: &str,
    bytes: &[u8],
    content_type: &str,
) {
    if bytes.is_empty() || bytes.len() > MAX_SINGLE_ASSET_CACHE_BYTES {
        return;
    }
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let key = asset_cache_key(server_url, path_and_query);
    let bin_path = dir.join(format!("{key}.bin"));
    let mime_path = dir.join(format!("{key}.mime"));
    if atomic_write_cache_file(&bin_path, bytes).is_err() {
        return;
    }
    let mime = if content_type.trim().is_empty() {
        "application/octet-stream"
    } else {
        content_type.trim()
    };
    let _ = atomic_write_cache_file(&mime_path, mime.as_bytes());
    prune_asset_cache_if_needed(dir);
}

fn clear_asset_cache_dir(dir: &Path) {
    if dir.exists() {
        let _ = std::fs::remove_dir_all(dir);
    }
}

fn read_asset_from_cache(
    app: &AppHandle,
    server_url: &str,
    path_and_query: &str,
) -> Option<(Vec<u8>, String)> {
    let dir = asset_cache_dir(app)?;
    read_asset_from_cache_dir(&dir, server_url, path_and_query)
}

fn write_asset_to_cache(
    app: &AppHandle,
    server_url: &str,
    path_and_query: &str,
    bytes: &[u8],
    content_type: &str,
) {
    let Some(dir) = asset_cache_dir(app) else {
        return;
    };
    write_asset_to_cache_dir(&dir, server_url, path_and_query, bytes, content_type);
}

fn clear_asset_cache(app: &AppHandle) {
    if let Some(dir) = asset_cache_dir(app) {
        clear_asset_cache_dir(&dir);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ClientConfig {
    pub server_url: Option<String>,
    #[serde(default)]
    pub close_behavior: Option<String>,
    #[serde(default)]
    pub session_persistence: Option<String>,
    #[serde(default)]
    pub auto_check_updates: Option<bool>,
    #[serde(default)]
    pub update_source: Option<String>,
    #[serde(default)]
    pub custom_update_url: Option<String>,
    #[serde(default)]
    pub skipped_version: Option<String>,
}

pub fn normalize_close_behavior(raw: Option<&str>) -> String {
    match raw.map(str::trim) {
        Some("background") => "background".to_string(),
        Some("quit") => "quit".to_string(),
        _ => "ask".to_string(),
    }
}

pub fn normalize_session_persistence(raw: Option<&str>) -> String {
    match raw.map(str::trim) {
        Some("memory_only") => "memory_only".to_string(),
        _ => "encrypted_disk".to_string(),
    }
}

pub fn normalize_update_source(raw: Option<&str>) -> String {
    match raw.map(str::trim) {
        Some("github") => "github".to_string(),
        Some("server") => "server".to_string(),
        Some("custom") => "custom".to_string(),
        _ => "auto".to_string(),
    }
}

pub fn normalize_update_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入更新清单地址".into());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("更新清单地址必须以 http:// 或 https:// 开头".into());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("更新清单地址格式无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("更新清单地址仅支持 http 或 https 协议且须包含主机名".into());
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct ServerProbeResult {
    pub ok: bool,
    pub version: String,
    pub normalized_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NativeHttpReq {
    pub method: String,
    pub path: String,
    pub headers: Option<HashMap<String, String>>,
    pub body_text: Option<String>,
    #[serde(default)]
    pub body_b64: Option<String>,
    pub response_type: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeHttpRes {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub is_base64: bool,
}

/// 校验并规范化自托管服务器地址（仅允许 http/https，去除末尾斜杠）
pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入服务器地址".into());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("服务器地址必须以 http:// 或 https:// 开头".into());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("服务器地址格式无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 http 或 https 协议".into());
    }
    if parsed.host_str().is_none() {
        return Err("服务器地址缺少主机名".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("服务器根地址不能包含查询参数或锚点".into());
    }
    let mut out = format!("{}://{}", parsed.scheme(), parsed.host_str().unwrap());
    if let Some(port) = parsed.port() {
        out.push(':');
        out.push_str(&port.to_string());
    }
    let path = parsed.path().trim_end_matches('/');
    if !path.is_empty() {
        out.push_str(path);
    }
    Ok(out)
}

/// 校验请求路径，防止拼接出任意外部 URL
pub fn validate_api_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if !trimmed.starts_with("/api/") && !trimmed.starts_with("/a/") {
        return Err("仅允许请求 /api/ 或 /a/ 相对路径".into());
    }
    if trimmed.starts_with("//") {
        return Err("非法的相对路径".into());
    }
    Ok(trimmed.to_string())
}

pub fn session_account_for(server_url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(server_url.as_bytes());
    let hex_str = hex::encode(hasher.finalize());
    format!("session-{}", &hex_str[..16])
}

/// 清洗字符串为纯可见 ASCII HTTP Header 值（0x20..=0x7E），防止非 ASCII 电脑名导致 reqwest 报错
pub(crate) fn sanitize_ascii_header_value(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii() && (' '..='~').contains(&c) {
                c
            } else {
                ' '
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed.trim().chars().take(64).collect();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

pub fn detect_device_name() -> String {
    let platform_label = match std::env::consts::OS {
        "macos" => "Mac",
        "windows" => "Windows",
        "linux" => "Linux",
        "ios" => "iOS",
        "android" => "Android",
        other => other,
    };
    let fallback = format!("{platform_label} App");

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Ok(out) = std::process::Command::new("scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout);
                let host_ascii = sanitize_ascii_header_value(&raw, "");
                if !host_ascii.is_empty() {
                    return sanitize_ascii_header_value(
                        &format!("{host_ascii} - {platform_label}"),
                        &fallback,
                    );
                }
            }
        }
        if let Ok(host) = std::env::var("HOSTNAME").or_else(|_| std::env::var("COMPUTERNAME")) {
            let host_ascii = sanitize_ascii_header_value(&host, "");
            if !host_ascii.is_empty() {
                return sanitize_ascii_header_value(
                    &format!("{host_ascii} - {platform_label}"),
                    &fallback,
                );
            }
        }
    }

    fallback
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {e}"))?;
    Ok(dir.join("client-config.json"))
}

pub fn load_client_config(app: &AppHandle) -> ClientConfig {
    let Ok(path) = config_file_path(app) else {
        return ClientConfig::default();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return ClientConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_client_config(app: &AppHandle, cfg: &ClientConfig) -> Result<(), String> {
    let path = config_file_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化配置失败: {e}"))?;
    std::fs::write(path, json).map_err(|e| format!("写入配置文件失败: {e}"))
}

const SESSION_ENC_MAGIC: &[u8; 8] = b"MTLYENC1";

pub(crate) fn session_store_path(dir: &Path) -> PathBuf {
    dir.join("session-store.json")
}

pub(crate) fn session_enc_path(dir: &Path) -> PathBuf {
    dir.join("session.enc")
}

pub(crate) fn session_salt_path(dir: &Path) -> PathBuf {
    dir.join(".session.salt")
}

fn set_restricted_file_mode(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
}

fn load_or_create_session_salt(dir: &Path) -> Result<[u8; 32], String> {
    let path = session_salt_path(dir);
    if let Ok(existing) = std::fs::read(&path) {
        if existing.len() == 32 {
            let mut out = [0u8; 32];
            out.copy_from_slice(&existing);
            return Ok(out);
        }
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("创建会话目录失败: {e}"))?;
    let mut salt = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut salt);
    atomic_write_cache_file(&path, &salt).map_err(|e| format!("写入会话盐文件失败: {e}"))?;
    set_restricted_file_mode(&path);
    Ok(salt)
}

fn derive_session_store_key(dir: &Path) -> Result<[u8; 32], String> {
    let salt = load_or_create_session_salt(dir)?;
    let canon = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let mut hasher = Sha256::new();
    hasher.update(b"motely-client-session-store-v1");
    hasher.update(std::env::consts::OS.as_bytes());
    hasher.update(canon.to_string_lossy().as_bytes());
    hasher.update(salt);
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    Ok(key)
}

pub(crate) fn purge_session_files(dir: &Path) {
    let _ = std::fs::remove_file(session_enc_path(dir));
    let _ = std::fs::remove_file(session_store_path(dir));
}

pub(crate) fn load_session_store(dir: &Path) -> HashMap<String, String> {
    let enc_path = session_enc_path(dir);
    let legacy_path = session_store_path(dir);

    if let Ok(raw) = std::fs::read(&enc_path) {
        if raw.len() > SESSION_ENC_MAGIC.len() + 12 && &raw[..8] == SESSION_ENC_MAGIC {
            if let Ok(key) = derive_session_store_key(dir) {
                if let Ok(cipher) = Aes256Gcm::new_from_slice(&key) {
                    let nonce = Nonce::from_slice(&raw[8..20]);
                    if let Ok(plain) = cipher.decrypt(nonce, &raw[20..]) {
                        if let Ok(map) = serde_json::from_slice::<HashMap<String, String>>(&plain) {
                            let _ = std::fs::remove_file(&legacy_path);
                            return map;
                        }
                    }
                }
            }
        }
    }

    // 兼容一次性迁移旧明文 session-store.json -> AES-GCM session.enc，并删除旧明文文件
    if let Ok(raw_legacy) = std::fs::read_to_string(&legacy_path) {
        if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&raw_legacy) {
            if !map.is_empty() {
                let _ = save_session_store(dir, &map);
            } else {
                let _ = std::fs::remove_file(&legacy_path);
            }
            return map;
        }
    }

    HashMap::new()
}

pub(crate) fn save_session_store(dir: &Path, store: &HashMap<String, String>) -> Result<(), String> {
    if store.is_empty() {
        purge_session_files(dir);
        return Ok(());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("创建会话目录失败: {e}"))?;
    let json = serde_json::to_vec(store).map_err(|e| format!("序列化会话失败: {e}"))?;
    let key = derive_session_store_key(dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("初始化会话加密失败: {e}"))?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, json.as_slice())
        .map_err(|e| format!("加密会话失败: {e}"))?;

    let mut payload = Vec::with_capacity(SESSION_ENC_MAGIC.len() + 12 + ciphertext.len());
    payload.extend_from_slice(SESSION_ENC_MAGIC);
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);

    let enc_path = session_enc_path(dir);
    atomic_write_cache_file(&enc_path, &payload).map_err(|e| format!("写入加密会话失败: {e}"))?;
    set_restricted_file_mode(&enc_path);
    let _ = std::fs::remove_file(session_store_path(dir));
    Ok(())
}

pub fn preload_session_for_server(
    config_dir: Option<&Path>,
    server_url: &str,
    session_lock: &Arc<RwLock<Option<String>>>,
    persistence_mode: &str,
) {
    if persistence_mode == "memory_only" {
        if let Some(dir) = config_dir {
            purge_session_files(dir);
        }
        if let Ok(mut guard) = session_lock.write() {
            *guard = None;
        }
        return;
    }
    let acc = session_account_for(server_url);
    let saved = config_dir.and_then(|dir| load_session_store(dir).remove(&acc));
    if let Ok(mut guard) = session_lock.write() {
        *guard = saved;
    }
}

fn is_memory_only_mode(state: &ClientState) -> bool {
    state
        .session_persistence
        .read()
        .ok()
        .map(|g| g.as_str() == "memory_only")
        .unwrap_or(false)
}

fn store_session(state: &ClientState, server_url: &str, token: &str) {
    if let Ok(mut guard) = state.session_token.write() {
        *guard = Some(token.to_string());
    }
    let dir = state.config_dir.read().ok().and_then(|g| g.clone());
    if let Some(dir) = dir {
        if is_memory_only_mode(state) {
            purge_session_files(&dir);
            return;
        }
        let acc = session_account_for(server_url);
        let mut store = load_session_store(&dir);
        store.insert(acc, token.to_string());
        let _ = save_session_store(&dir, &store);
    }
}

fn clear_session_for(state: &ClientState, server_url: Option<&str>) {
    if let Ok(mut guard) = state.session_token.write() {
        *guard = None;
    }
    let dir = state.config_dir.read().ok().and_then(|g| g.clone());
    let Some(dir) = dir else {
        return;
    };
    if is_memory_only_mode(state) {
        purge_session_files(&dir);
        return;
    }
    if let Some(url) = server_url {
        let acc = session_account_for(url);
        let mut store = load_session_store(&dir);
        if store.remove(&acc).is_some() {
            let _ = save_session_store(&dir, &store);
        }
    }
}

pub(crate) fn require_server_url(state: &ClientState) -> Result<String, String> {
    state
        .server_url
        .read()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "尚未配置 Motely 服务器地址".to_string())
}

pub(crate) fn current_session_token(state: &ClientState) -> Option<String> {
    state.session_token.read().ok().and_then(|g| g.clone())
}

pub(crate) fn extract_raw_asset_sha(path_and_query: &str) -> Option<&str> {
    if path_and_query.contains('?') {
        return None;
    }
    let rest = path_and_query.strip_prefix("/a/")?;
    if rest.len() == 64 && rest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        Some(rest)
    } else {
        None
    }
}

pub(crate) fn verify_response_integrity(
    bytes: &[u8],
    headers: &HeaderMap,
    expected_sha_override: Option<&str>,
) -> Result<(), String> {
    if let Some(exp_size) = headers
        .get("x-motely-size")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<usize>().ok())
    {
        if bytes.len() != exp_size {
            return Err(format!(
                "下载文件大小校验失败：预期 {} 字节，实际 {} 字节（可能发生网络丢包）",
                exp_size,
                bytes.len()
            ));
        }
    }

    let hdr_sha = headers
        .get("x-motely-sha256")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.len() == 64);

    let target_sha = expected_sha_override
        .map(|s| s.to_ascii_lowercase())
        .or(hdr_sha);

    if let Some(expected) = target_sha {
        let actual = hex::encode(Sha256::digest(bytes));
        if actual != expected {
            return Err(format!(
                "下载文件 SHA-256 校验失败：预期 {expected}，实际 {actual}"
            ));
        }
    }
    Ok(())
}

/// 从响应头 Set-Cookie 中提取 motely_session（兼容 0.1.0 未返回 JSON session_token 的服务端）
pub(crate) fn extract_session_from_set_cookies(headers: &HeaderMap) -> Option<String> {
    for raw_val in headers.get_all(SET_COOKIE) {
        let Ok(s) = raw_val.to_str() else {
            continue;
        };
        let first_pair = s.split(';').next().unwrap_or("").trim();
        if let Some(tok) = first_pair.strip_prefix("motely_session=") {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub(crate) fn apply_native_headers(
    mut builder: reqwest::RequestBuilder,
    state: &ClientState,
) -> reqwest::RequestBuilder {
    builder = builder
        .header("X-Motely-Client", "native")
        .header("X-Motely-Platform", std::env::consts::OS);
    if let Ok(dev_hdr) = HeaderValue::from_str(&state.device_name) {
        builder = builder.header("X-Motely-Device-Name", dev_hdr);
    }
    if let Some(tok) = current_session_token(state) {
        if let Ok(bearer) = HeaderValue::from_str(&format!("Bearer {tok}")) {
            builder = builder.header(AUTHORIZATION, bearer);
        }
        if let Ok(cookie) = HeaderValue::from_str(&format!("motely_session={tok}")) {
            builder = builder.header(COOKIE, cookie);
        }
    }
    builder
}

/// 返回 true 表示本次响应清空了会话（登出或 401 UNAUTHORIZED）
pub(crate) fn maybe_update_session_from_response(
    state: &ClientState,
    server_url: &str,
    path: &str,
    status: u16,
    body_text: &str,
    cookie_token: Option<&str>,
) -> bool {
    let clean_path = path.split('?').next().unwrap_or(path);
    let is_session_issue = matches!(
        clean_path,
        "/api/setup/finish" | "/api/auth/passphrase" | "/api/auth/recovery"
    ) || (clean_path.starts_with("/api/pair/") && clean_path.ends_with("/poll"));

    if (200..300).contains(&status) {
        if clean_path == "/api/auth/logout" {
            clear_session_for(state, Some(server_url));
            return true;
        }
        if is_session_issue {
            let json_tok = serde_json::from_str::<serde_json::Value>(body_text)
                .ok()
                .and_then(|j| {
                    j.get("session_token")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                })
                .filter(|s| !s.is_empty());

            if let Some(tok) = json_tok.or_else(|| cookie_token.map(str::to_string)) {
                store_session(state, server_url, &tok);
            }
        }
    } else if status == 401 {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(body_text) {
            if json.get("code").and_then(|v| v.as_str()) == Some("UNAUTHORIZED") {
                clear_session_for(state, Some(server_url));
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub fn get_server_url(state: tauri::State<'_, ClientState>) -> Option<String> {
    state.server_url.read().ok().and_then(|g| g.clone())
}

#[tauri::command]
pub fn set_server_url(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    url: String,
) -> Result<String, String> {
    let normalized = normalize_server_url(&url)?;
    let prev_url = state.server_url.read().ok().and_then(|g| g.clone());
    let mut cfg = load_client_config(&app);
    cfg.server_url = Some(normalized.clone());
    save_client_config(&app, &cfg)?;
    if let Ok(mut guard) = state.server_url.write() {
        *guard = Some(normalized.clone());
    }
    if prev_url.as_deref() != Some(normalized.as_str()) {
        clear_asset_cache(&app);
    }
    let cfg_dir = state.config_dir.read().ok().and_then(|g| g.clone());
    let mode = state
        .session_persistence
        .read()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| "encrypted_disk".to_string());
    preload_session_for_server(cfg_dir.as_deref(), &normalized, &state.session_token, &mode);
    Ok(normalized)
}

#[tauri::command]
pub fn set_session_persistence(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    mode: String,
) -> Result<String, String> {
    let normalized = normalize_session_persistence(Some(mode.as_str()));
    let mut cfg = load_client_config(&app);
    cfg.session_persistence = Some(normalized.clone());
    save_client_config(&app, &cfg)?;
    if let Ok(mut guard) = state.session_persistence.write() {
        *guard = normalized.clone();
    }

    let dir = state.config_dir.read().ok().and_then(|g| g.clone());
    if let Some(dir) = dir {
        if normalized == "memory_only" {
            purge_session_files(&dir);
        } else {
            let srv = state.server_url.read().ok().and_then(|g| g.clone());
            let tok = current_session_token(&state);
            if let (Some(url), Some(token)) = (srv, tok) {
                let acc = session_account_for(&url);
                let mut store = load_session_store(&dir);
                store.insert(acc, token);
                let _ = save_session_store(&dir, &store);
            }
        }
    }
    Ok(normalized)
}

#[tauri::command]
pub fn set_close_behavior(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    behavior: String,
) -> Result<String, String> {
    let normalized = normalize_close_behavior(Some(behavior.as_str()));
    let mut cfg = load_client_config(&app);
    cfg.close_behavior = Some(normalized.clone());
    save_client_config(&app, &cfg)?;
    if let Ok(mut guard) = state.close_behavior.write() {
        *guard = normalized.clone();
    }
    Ok(normalized)
}

#[tauri::command]
pub fn clear_session(app: AppHandle, state: tauri::State<'_, ClientState>) -> Result<(), String> {
    let srv = state.server_url.read().ok().and_then(|g| g.clone());
    clear_session_for(&state, srv.as_deref());
    clear_asset_cache(&app);
    Ok(())
}

#[tauri::command]
pub async fn probe_server(
    state: tauri::State<'_, ClientState>,
    url: String,
) -> Result<ServerProbeResult, String> {
    let normalized = normalize_server_url(&url)?;
    let target = format!("{normalized}/api/health");
    let res = state
        .http
        .get(&target)
        .timeout(Duration::from_secs(8))
        .header("X-Motely-Client", "native")
        .send()
        .await
        .map_err(|e| format!("无法连接服务器: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("服务器健康检查失败: HTTP {}", res.status().as_u16()));
    }
    let raw_bytes = res
        .bytes()
        .await
        .map_err(|e| format!("读取服务器健康检查响应失败: {e}"))?;
    let json: serde_json::Value = serde_json::from_slice(&raw_bytes)
        .map_err(|e| format!("服务器响应不是有效的 Motely 健康检查 JSON: {e}"))?;
    let ok = json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if !ok {
        return Err("目标服务未返回 ok: true，请确认是否为 Motely 服务端".into());
    }
    let version = json
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();

    Ok(ServerProbeResult {
        ok,
        version,
        normalized_url: normalized,
    })
}

#[tauri::command]
pub async fn native_http_request(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    req: NativeHttpReq,
) -> Result<NativeHttpRes, String> {
    let server_url = require_server_url(&state)?;
    let path = validate_api_path(&req.path)?;
    let full_url = format!("{server_url}{path}");
    let method = reqwest::Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("无效 HTTP 方法: {e}"))?;

    let mut builder = state.http.request(method, &full_url);
    let mut has_content_type = false;
    if let Some(hdrs) = req.headers {
        for (k, v) in hdrs {
            if k.eq_ignore_ascii_case("authorization") || k.eq_ignore_ascii_case("cookie") {
                continue;
            }
            if k.eq_ignore_ascii_case("content-type") {
                has_content_type = true;
            }
            builder = builder.header(&k, &v);
        }
    }
    if let Some(b64) = req.body_b64 {
        let raw = BASE64
            .decode(b64.trim())
            .map_err(|e| format!("解码请求体失败: {e}"))?;
        if !has_content_type {
            builder = builder.header(CONTENT_TYPE, "application/octet-stream");
        }
        builder = builder.body(raw);
    } else if let Some(body) = req.body_text {
        builder = builder.body(body);
    }
    builder = apply_native_headers(builder, &state);

    let res = builder
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {e}"))?;
    let status = res.status().as_u16();
    let cookie_token = extract_session_from_set_cookies(res.headers());
    let mut res_headers = HashMap::new();
    for (k, v) in res.headers() {
        if let Ok(vs) = v.to_str() {
            res_headers.insert(k.as_str().to_ascii_lowercase(), vs.to_string());
        }
    }
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("读取响应体失败: {e}"))?;

    let want_base64 = req.response_type.as_deref() == Some("base64");
    if want_base64 {
        return Ok(NativeHttpRes {
            status,
            headers: res_headers,
            body: BASE64.encode(&bytes),
            is_base64: true,
        });
    }

    let text = String::from_utf8_lossy(&bytes).to_string();
    if maybe_update_session_from_response(
        &state,
        &server_url,
        &path,
        status,
        &text,
        cookie_token.as_deref(),
    ) {
        clear_asset_cache(&app);
    }
    Ok(NativeHttpRes {
        status,
        headers: res_headers,
        body: text,
        is_base64: false,
    })
}

#[tauri::command]
pub async fn native_upload_multipart(
    state: tauri::State<'_, ClientState>,
    path: String,
    fields: HashMap<String, String>,
    file_field: String,
    file_name: String,
    mime_type: String,
    bytes_b64: String,
) -> Result<NativeHttpRes, String> {
    let server_url = require_server_url(&state)?;
    let path = validate_api_path(&path)?;
    let full_url = format!("{server_url}{path}");
    let raw_bytes = BASE64
        .decode(bytes_b64.trim())
        .map_err(|e| format!("解码上传文件失败: {e}"))?;

    let mut form = reqwest::multipart::Form::new();
    for (k, v) in fields {
        form = form.text(k, v);
    }
    let part = reqwest::multipart::Part::bytes(raw_bytes)
        .file_name(file_name)
        .mime_str(if mime_type.trim().is_empty() {
            "application/octet-stream"
        } else {
            &mime_type
        })
        .map_err(|e| format!("无效 MIME 类型: {e}"))?;
    form = form.part(file_field, part);

    let builder = apply_native_headers(state.http.post(&full_url).multipart(form), &state);
    let res = builder
        .send()
        .await
        .map_err(|e| format!("上传请求失败: {e}"))?;
    let status = res.status().as_u16();
    let cookie_token = extract_session_from_set_cookies(res.headers());
    let mut res_headers = HashMap::new();
    for (k, v) in res.headers() {
        if let Ok(vs) = v.to_str() {
            res_headers.insert(k.as_str().to_ascii_lowercase(), vs.to_string());
        }
    }
    let text = res
        .text()
        .await
        .map_err(|e| format!("读取上传响应失败: {e}"))?;
    maybe_update_session_from_response(
        &state,
        &server_url,
        &path,
        status,
        &text,
        cookie_token.as_deref(),
    );

    Ok(NativeHttpRes {
        status,
        headers: res_headers,
        body: text,
        is_base64: false,
    })
}

#[tauri::command]
pub async fn native_download_bytes(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let server_url = require_server_url(&state)?;
    let path = validate_api_path(&path)?;
    let cacheable = path.starts_with("/a/") && current_session_token(&state).is_some();
    if cacheable {
        if let Some((cached, _mime)) = read_asset_from_cache(&app, &server_url, &path) {
            return Ok(tauri::ipc::Response::new(cached));
        }
    }

    let full_url = format!("{server_url}{path}");
    let builder = apply_native_headers(state.http.get(&full_url), &state);
    let res = builder
        .send()
        .await
        .map_err(|e| format!("下载请求失败: {e}"))?;
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        let text = res.text().await.unwrap_or_default();
        maybe_update_session_from_response(&state, &server_url, &path, status, &text, None);
        return Err(format!("__MOTELY_HTTP__:{status}:{text}"));
    }
    let content_type = res
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let res_headers = res.headers().clone();
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("读取下载内容失败: {e}"))?;
    let vec = bytes.to_vec();
    if status == 200 {
        verify_response_integrity(&vec, &res_headers, extract_raw_asset_sha(&path))?;
    }
    if cacheable && status == 200 {
        write_asset_to_cache(&app, &server_url, &path, &vec, &content_type);
    }
    Ok(tauri::ipc::Response::new(vec))
}

pub(crate) fn parse_filename_from_disposition(disp: Option<&str>, fallback: &str) -> String {
    if let Some(d) = disp {
        if let Some(pos) = d.find("filename=\"") {
            let rest = &d[pos + 10..];
            if let Some(end) = rest.find('"') {
                let candidate = rest[..end].trim();
                if !candidate.is_empty() {
                    return candidate.to_string();
                }
            }
        }
    }
    fallback.to_string()
}

pub async fn pick_and_write_file(
    app: &AppHandle,
    suggested_name: &str,
    data: &[u8],
) -> Result<bool, String> {
    let app_handle = app.clone();
    let name = suggested_name.to_string();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_handle
            .dialog()
            .file()
            .set_file_name(&name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("等待保存对话框失败: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(false);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("无法解析保存路径: {e}"))?;
    std::fs::write(&path, data).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn native_download_and_save(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    path: String,
    fallback_filename: String,
) -> Result<bool, String> {
    let server_url = require_server_url(&state)?;
    let path = validate_api_path(&path)?;
    let full_url = format!("{server_url}{path}");

    let builder = apply_native_headers(state.http.get(&full_url), &state);
    let res = builder
        .send()
        .await
        .map_err(|e| format!("下载请求失败: {e}"))?;
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        let text = res.text().await.unwrap_or_default();
        maybe_update_session_from_response(&state, &server_url, &path, status, &text, None);
        return Err(format!("__MOTELY_HTTP__:{status}:{text}"));
    }
    let disp = res
        .headers()
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let target_name = parse_filename_from_disposition(disp.as_deref(), &fallback_filename);
    let res_headers = res.headers().clone();
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("读取下载内容失败: {e}"))?;
    if status == 200 {
        verify_response_integrity(&bytes, &res_headers, extract_raw_asset_sha(&path))?;
    }

    pick_and_write_file(&app, &target_name, &bytes).await
}

#[tauri::command]
pub async fn save_bytes_dialog(
    app: AppHandle,
    filename: String,
    bytes_b64: String,
) -> Result<bool, String> {
    let data = BASE64
        .decode(bytes_b64.trim())
        .map_err(|e| format!("解码待保存内容失败: {e}"))?;
    pick_and_write_file(&app, &filename, &data).await
}

fn plain_text_response(status: u16, msg: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

fn is_allowed_asset_protocol_path(path_and_query: &str) -> bool {
    if path_and_query.starts_with("//") || path_and_query.contains("..") {
        return false;
    }
    let (path, query) = match path_and_query.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (path_and_query, None),
    };
    if path.starts_with("/a/") {
        return true;
    }
    if let Some(rest) = path.strip_prefix("/api/drop/") {
        if let Some(id) = rest.strip_suffix("/download") {
            let valid_id = !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
            let valid_query = matches!(query, None | Some("thumb=1") | Some("inline=1"));
            return valid_id && valid_query;
        }
    }
    false
}

/// 异步自定义协议处理器（motely-asset://）：为 WebView 中的 <img> 透明附带原生 Bearer 会话鉴权
pub async fn handle_asset_protocol(
    app: &AppHandle,
    req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    if req.method() != tauri::http::Method::GET {
        return plain_text_response(405, "Method Not Allowed");
    }
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/");
    if !is_allowed_asset_protocol_path(path_and_query) {
        return plain_text_response(403, "Forbidden asset path");
    }

    let state = app.state::<ClientState>();
    let Ok(server_url) = require_server_url(&state) else {
        return plain_text_response(503, "Server URL not configured");
    };
    let has_session = current_session_token(&state).is_some();
    if has_session {
        if let Some((cached, content_type)) =
            read_asset_from_cache(app, &server_url, path_and_query)
        {
            return tauri::http::Response::builder()
                .status(200)
                .header(CONTENT_TYPE, content_type)
                .header("X-Content-Type-Options", "nosniff")
                .header("Cache-Control", "private, max-age=31536000, immutable")
                .body(cached)
                .unwrap_or_else(|_| plain_text_response(500, "Failed to build cached response"));
        }
    }

    let full_url = format!("{server_url}{path_and_query}");
    let builder = apply_native_headers(state.http.get(&full_url), &state);
    let Ok(res) = builder.send().await else {
        return plain_text_response(502, "Failed to reach Motely server");
    };

    let status = res.status().as_u16();
    let content_type = res
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let cache_ctrl = res
        .headers()
        .get(reqwest::header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let res_headers = res.headers().clone();
    let body = res.bytes().await.map(|b| b.to_vec()).unwrap_or_default();

    if status == 200 {
        if verify_response_integrity(&body, &res_headers, extract_raw_asset_sha(path_and_query)).is_err() {
            return plain_text_response(502, "Asset integrity verification failed");
        }
        if has_session {
            write_asset_to_cache(app, &server_url, path_and_query, &body, &content_type);
        }
    }

    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header(CONTENT_TYPE, content_type)
        .header("X-Content-Type-Options", "nosniff");
    if let Some(cc) = cache_ctrl {
        builder = builder.header("Cache-Control", cc);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| plain_text_response(500, "Failed to build asset response"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    fn make_temp_cache_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "motely-client-cache-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn asset_cache_key_separates_servers_and_queries() {
        let k1 = asset_cache_key("https://a.example.com", "/a/abc?w=256");
        let k2 = asset_cache_key("https://a.example.com", "/a/abc?w=1200");
        let k3 = asset_cache_key("https://b.example.com", "/a/abc?w=256");
        assert_ne!(k1, k2);
        assert_ne!(k1, k3);
        assert_ne!(k2, k3);
        assert_eq!(k1.len(), 64);
    }

    #[test]
    fn disk_cache_roundtrip_and_clear() {
        let dir = make_temp_cache_dir("roundtrip");
        let server = "https://note.example.com";
        let path = "/a/deadbeef?w=1200";
        assert!(read_asset_from_cache_dir(&dir, server, path).is_none());

        write_asset_to_cache_dir(&dir, server, path, b"jpeg-bytes", "image/jpeg");
        let (bytes, mime) = read_asset_from_cache_dir(&dir, server, path).expect("cache hit");
        assert_eq!(bytes, b"jpeg-bytes");
        assert_eq!(mime, "image/jpeg");

        // 空字节不应被缓存
        write_asset_to_cache_dir(&dir, server, "/a/empty", b"", "image/png");
        assert!(read_asset_from_cache_dir(&dir, server, "/a/empty").is_none());

        clear_asset_cache_dir(&dir);
        assert!(!dir.exists());
    }

    #[test]
    fn disk_cache_prunes_oldest_files_beyond_limit() {
        let dir = make_temp_cache_dir("prune");
        let server = "https://note.example.com";
        for idx in 0..4 {
            write_asset_to_cache_dir(
                &dir,
                server,
                &format!("/a/item{idx}"),
                format!("payload-{idx}").as_bytes(),
                "image/jpeg",
            );
            std::thread::sleep(Duration::from_millis(15));
        }

        prune_asset_cache_with_limit(&dir, 2);

        assert!(read_asset_from_cache_dir(&dir, server, "/a/item0").is_none());
        assert!(read_asset_from_cache_dir(&dir, server, "/a/item1").is_none());
        assert!(read_asset_from_cache_dir(&dir, server, "/a/item2").is_some());
        assert!(read_asset_from_cache_dir(&dir, server, "/a/item3").is_some());

        clear_asset_cache_dir(&dir);
    }

    #[test]
    fn allowed_asset_protocol_paths_allow_drop_preview_and_reject_other_apis() {
        assert!(is_allowed_asset_protocol_path("/a/deadbeef?w=256"));
        assert!(is_allowed_asset_protocol_path(
            "/api/drop/0905977d-1b22-40eb-b136-210d5113fc31/download?thumb=1"
        ));
        assert!(is_allowed_asset_protocol_path(
            "/api/drop/0905977d-1b22-40eb-b136-210d5113fc31/download?inline=1"
        ));

        assert!(!is_allowed_asset_protocol_path("/api/notes"));
        assert!(!is_allowed_asset_protocol_path("/api/drop/../etc/passwd/download"));
        assert!(!is_allowed_asset_protocol_path("/api/drop/abc/share"));
        assert!(!is_allowed_asset_protocol_path("//evil.example.com/a/deadbeef"));
    }
}
