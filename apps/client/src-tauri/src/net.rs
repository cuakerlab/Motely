use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::header::{
    HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_DISPOSITION, CONTENT_TYPE, COOKIE, SET_COOKIE,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use url::Url;

use crate::ClientState;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ClientConfig {
    pub server_url: Option<String>,
    #[serde(default)]
    pub close_behavior: Option<String>,
}

pub fn normalize_close_behavior(raw: Option<&str>) -> String {
    match raw.map(str::trim) {
        Some("background") => "background".to_string(),
        Some("quit") => "quit".to_string(),
        _ => "ask".to_string(),
    }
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

pub(crate) fn session_store_path(dir: &Path) -> PathBuf {
    dir.join("session-store.json")
}

pub(crate) fn load_session_store(dir: &Path) -> HashMap<String, String> {
    let path = session_store_path(dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub(crate) fn save_session_store(dir: &Path, store: &HashMap<String, String>) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建会话目录失败: {e}"))?;
    let path = session_store_path(dir);
    let json = serde_json::to_string_pretty(store).map_err(|e| format!("序列化会话失败: {e}"))?;
    std::fs::write(&path, json).map_err(|e| format!("写入会话文件失败: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn preload_session_for_server(
    config_dir: Option<&Path>,
    server_url: &str,
    session_lock: &Arc<RwLock<Option<String>>>,
) {
    let acc = session_account_for(server_url);
    let saved = config_dir.and_then(|dir| load_session_store(dir).remove(&acc));
    if let Ok(mut guard) = session_lock.write() {
        *guard = saved;
    }
}

fn store_session(state: &ClientState, server_url: &str, token: &str) {
    if let Ok(mut guard) = state.session_token.write() {
        *guard = Some(token.to_string());
    }
    let dir = state.config_dir.read().ok().and_then(|g| g.clone());
    if let Some(dir) = dir {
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
    if let Some(url) = server_url {
        let dir = state.config_dir.read().ok().and_then(|g| g.clone());
        if let Some(dir) = dir {
            let acc = session_account_for(url);
            let mut store = load_session_store(&dir);
            if store.remove(&acc).is_some() {
                let _ = save_session_store(&dir, &store);
            }
        }
    }
}

fn require_server_url(state: &ClientState) -> Result<String, String> {
    state
        .server_url
        .read()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "尚未配置 Motely 服务器地址".to_string())
}

fn current_session_token(state: &ClientState) -> Option<String> {
    state.session_token.read().ok().and_then(|g| g.clone())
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

fn apply_native_headers(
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

fn maybe_update_session_from_response(
    state: &ClientState,
    server_url: &str,
    path: &str,
    status: u16,
    body_text: &str,
    cookie_token: Option<&str>,
) {
    let clean_path = path.split('?').next().unwrap_or(path);
    let is_session_issue = matches!(
        clean_path,
        "/api/setup/finish" | "/api/auth/passphrase" | "/api/auth/recovery"
    ) || (clean_path.starts_with("/api/pair/") && clean_path.ends_with("/poll"));

    if (200..300).contains(&status) {
        if clean_path == "/api/auth/logout" {
            clear_session_for(state, Some(server_url));
            return;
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
            }
        }
    }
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
    let mut cfg = load_client_config(&app);
    cfg.server_url = Some(normalized.clone());
    save_client_config(&app, &cfg)?;
    if let Ok(mut guard) = state.server_url.write() {
        *guard = Some(normalized.clone());
    }
    let cfg_dir = state.config_dir.read().ok().and_then(|g| g.clone());
    preload_session_for_server(cfg_dir.as_deref(), &normalized, &state.session_token);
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
pub fn clear_session(state: tauri::State<'_, ClientState>) -> Result<(), String> {
    let srv = state.server_url.read().ok().and_then(|g| g.clone());
    clear_session_for(&state, srv.as_deref());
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
    state: tauri::State<'_, ClientState>,
    req: NativeHttpReq,
) -> Result<NativeHttpRes, String> {
    let server_url = require_server_url(&state)?;
    let path = validate_api_path(&req.path)?;
    let full_url = format!("{server_url}{path}");
    let method = reqwest::Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("无效 HTTP 方法: {e}"))?;

    let mut builder = state.http.request(method, &full_url);
    if let Some(hdrs) = req.headers {
        for (k, v) in hdrs {
            if k.eq_ignore_ascii_case("authorization") || k.eq_ignore_ascii_case("cookie") {
                continue;
            }
            builder = builder.header(&k, &v);
        }
    }
    if let Some(body) = req.body_text {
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
    state: tauri::State<'_, ClientState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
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
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("读取下载内容失败: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes.to_vec()))
}

fn parse_filename_from_disposition(disp: Option<&str>, fallback: &str) -> String {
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
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("读取下载内容失败: {e}"))?;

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
    if !path_and_query.starts_with("/a/") || path_and_query.starts_with("//") {
        return plain_text_response(403, "Forbidden asset path");
    }

    let state = app.state::<ClientState>();
    let Ok(server_url) = require_server_url(&state) else {
        return plain_text_response(503, "Server URL not configured");
    };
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
    let body = res.bytes().await.map(|b| b.to_vec()).unwrap_or_default();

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
