use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::{Extension, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

use motely_auth::audit::{list_audit_for_user, record_audit_for_user};
use motely_auth::capture::{
    create_capture_token_for_user, delete_capture_token_for_user, list_capture_tokens_for_user,
    verify_capture_token_with_user,
};
use motely_auth::family::{
    count_active_users, ensure_owner_user, find_user_for_login, get_family_config,
    get_user_by_id, update_user_passphrase, update_user_totp, PublicUserInfo, OWNER_USER_ID,
};
use motely_auth::is_initialized;
use motely_auth::pairing::PairPollResult;
use motely_auth::passphrase::{
    estimate_passphrase_bits, generate_passphrase, hash_passphrase, verify_passphrase,
    MIN_PASSPHRASE_BITS,
};
use motely_auth::session::{
    create_session_for_user, delete_session, is_step_up_valid, list_devices_for_user,
    refresh_step_up, revoke_device_for_user, verify_session,
};
use motely_auth::setup::{
    generate_and_store_recovery_codes_for_user, redeem_recovery_code_for_user,
    remaining_recovery_codes_for_user,
};
use motely_auth::totp::{
    decrypt_totp_secret, encrypt_totp_secret, generate_secret_base32, otpauth_uri, verify_code,
};
use motely_core::model::{CoreError, CreateNoteInput};

use crate::captcha::{CaptchaError, VerifyCaptchaInput};
use crate::middleware::{build_session_cookie, extract_session_token, AuthedSession};
use crate::routes::{ApiError, AppState};

pub(crate) const STEP_UP_WINDOW_SECS: i64 = 300;
pub(crate) const SESSION_TTL_DAYS: i64 = 30;

/// 解析真实客户端 IP，用于限速与审计。
///
/// 安全要点：只信任**最近一层**反向代理写入的地址，绝不取 X-Forwarded-For 的第一个值。
/// XFF 的语义是「客户端, 代理1, 代理2 ...」，最左侧是客户端自己填的，可任意伪造；
/// 只有最右侧（由我们自己的 Caddy/Nginx 追加）才可信。
///
/// 优先级：
/// 1. X-Real-IP —— Caddy/Nginx 配置里显式 `header_up X-Real-IP {remote_host}` / `$remote_addr`，
///    单值且由代理覆盖，最可靠。
/// 2. X-Forwarded-For 的**最后一个**值。
/// 3. 兜底回环地址。
pub(crate) fn client_ip(headers: &HeaderMap) -> String {
    if let Some(real) = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return real.to_string();
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(last) = xff.split(',').map(str::trim).filter(|s| !s.is_empty()).last() {
            return last.to_string();
        }
    }
    "127.0.0.1".to_string()
}

/// 限速维度 key：IP 维度 + 账号维度。
///
/// 只按 IP 限速会被「伪造转发头 / 换 IP」绕过；叠加账号维度后，
/// 攻击者即便每次换来源，同一账号的失败次数依然会累积并触发锁定。
pub(crate) fn rate_keys(ip: &str, username: Option<&str>) -> Vec<String> {
    let mut keys = vec![format!("ip:{ip}")];
    if let Some(u) = username.map(str::trim).filter(|s| !s.is_empty()) {
        keys.push(format!("user:{}", u.to_ascii_lowercase()));
    }
    keys
}

pub(crate) fn is_native_client(headers: &HeaderMap) -> bool {
    headers
        .get("x-motely-client")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().eq_ignore_ascii_case("native"))
        .unwrap_or(false)
}

pub(crate) fn infer_device_kind(headers: &HeaderMap, default_kind: &str) -> &'static str {
    if !is_native_client(headers) {
        return match default_kind {
            "recovery" => "recovery",
            "paired" => "paired",
            _ => "web",
        };
    }
    let platform = headers
        .get("x-motely-platform")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    match platform.as_str() {
        "ios" | "android" | "harmonyos" | "harmony" => "mobile",
        "macos" | "windows" | "linux" => "desktop",
        _ => "native",
    }
}

pub(crate) fn infer_device_name(headers: &HeaderMap, explicit: Option<String>) -> String {
    if let Some(n) = explicit.filter(|s| !s.trim().is_empty()) {
        return n.trim().chars().take(64).collect();
    }
    if let Some(hdr_name) = headers
        .get("x-motely-device-name")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return hdr_name.chars().take(64).collect();
    }
    if let Some(platform) = headers
        .get("x-motely-platform")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
    {
        match platform.as_str() {
            "macos" => return "Mac · Desktop".into(),
            "windows" => return "Windows · Desktop".into(),
            "linux" => return "Linux · Desktop".into(),
            "ios" => return "iOS · App".into(),
            "android" => return "Android · App".into(),
            "harmonyos" | "harmony" => return "HarmonyOS · App".into(),
            _ => {}
        }
    }
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if ua.contains("iPhone") {
        "iPhone · Web".into()
    } else if ua.contains("iPad") {
        "iPad · Web".into()
    } else if ua.contains("Android") {
        "Android · Web".into()
    } else if ua.contains("Macintosh") {
        "Mac · Web".into()
    } else if ua.contains("Windows") {
        "Windows · Web".into()
    } else {
        "浏览器设备".into()
    }
}

pub(crate) fn step_up_required() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": "敏感操作需要重新验证访问口令",
            "code": "STEP_UP_REQUIRED"
        })),
    )
        .into_response()
}

pub(crate) fn with_cookie(status: StatusCode, cookie: String, body: serde_json::Value) -> Response {
    let mut headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        headers.insert(header::SET_COOKIE, v);
    }
    (status, headers, Json(body)).into_response()
}

fn is_valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
}

pub fn resolve_public_domain(configured: Option<&str>, headers: &HeaderMap) -> Option<String> {
    if let Some(d) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(d.to_string());
    }
    if let Some(xfh) = headers.get("x-forwarded-host").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xfh.split(',').next().map(str::trim) {
            if is_valid_host(first) {
                return Some(first.to_string());
            }
        }
    }
    if let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        let host = host.trim();
        if is_valid_host(host) {
            return Some(host.to_string());
        }
    }
    None
}

fn strip_port(host: &str) -> &str {
    if host.starts_with('[') {
        host
    } else {
        host.split(':').next().unwrap_or(host)
    }
}

pub async fn auth_status(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let token = extract_session_token(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;

    let initialized = is_initialized(db.conn())
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let family_cfg = get_family_config(db.conn())
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let active_users = count_active_users(db.conn()).unwrap_or(0);

    let session_info = match token {
        Some(t) => verify_session(db.conn(), &t).ok().flatten(),
        None => None,
    };
    let device_id = session_info.as_ref().map(|s| s.device_id.clone());
    let current_user = session_info
        .as_ref()
        .and_then(|s| get_user_by_id(db.conn(), &s.user_id).ok().flatten())
        .map(|u| PublicUserInfo::from(&u));

    let totp_enabled: bool = if let Some(ref u) = current_user {
        u.totp_enabled
    } else if initialized {
        db.conn()
            .query_row("SELECT totp_enabled FROM auth_config WHERE id = 1", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0)
            != 0
    } else {
        false
    };

    let public_domain = resolve_public_domain(st.public_domain.as_deref(), &headers);

    Ok(Json(json!({
        "initialized": initialized,
        "authenticated": initialized && device_id.is_some(),
        "totp_enabled": totp_enabled,
        "device_id": device_id,
        "public_domain": public_domain,
        "family_enabled": family_cfg.enabled,
        "family_name": family_cfg.family_name,
        "has_multiple_users": active_users > 1,
        "user": current_user,
        "demo": crate::demo::enabled(),
    })))
}

pub async fn issue_captcha(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    match st.captcha.issue(&ip) {
        Ok(issued) => Ok(Json(issued).into_response()),
        Err(CaptchaError::RateLimited) => Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "验证码请求过于频繁，请稍后再试" })),
        )
            .into_response()),
        Err(_) => Ok((
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "生成验证码失败" })),
        )
            .into_response()),
    }
}

pub async fn verify_captcha(
    State(st): State<AppState>,
    Json(req): Json<VerifyCaptchaInput>,
) -> Result<Response, ApiError> {
    match st.captcha.verify(&req) {
        Ok(captcha_token) => Ok(Json(json!({
            "ok": true,
            "captcha_token": captcha_token,
            "expires_in_secs": 180,
        }))
        .into_response()),
        Err(CaptchaError::InvalidOrExpired) => Ok((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "验证码已过期，请刷新重试", "code": "CAPTCHA_EXPIRED" })),
        )
            .into_response()),
        Err(CaptchaError::VerificationFailed) => Ok((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "滑块拼图未对齐或行为校验未通过，请重试", "code": "CAPTCHA_FAILED" })),
        )
            .into_response()),
        Err(CaptchaError::RateLimited) => Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "验证码尝试过于频繁，请稍后再试" })),
        )
            .into_response()),
    }
}

#[derive(Deserialize)]
pub struct VerifyTokenReq {
    pub token: String,
}

pub async fn setup_verify_token(
    State(st): State<AppState>,
    Json(req): Json<VerifyTokenReq>,
) -> Result<impl IntoResponse, ApiError> {
    {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        if is_initialized(db.conn()).map_err(|e| CoreError::Crypto(e.to_string()))? {
            return Err(CoreError::InvalidInput("实例已完成初始化".into()).into());
        }
    }
    if !st.setup_tokens.verify(&req.token) {
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "初始化令牌无效或已过期" })),
        )
            .into_response());
    }
    Ok(Json(json!({
        "ok": true,
        "suggested_passphrase": generate_passphrase(),
    }))
    .into_response())
}

#[derive(Deserialize)]
pub struct SetupFinishReq {
    pub token: String,
    pub passphrase: String,
    pub device_name: Option<String>,
}

pub async fn setup_finish(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SetupFinishReq>,
) -> Result<Response, ApiError> {
    let pass = req.passphrase.trim();
    if pass.len() < 8 {
        return Err(CoreError::InvalidInput("访问口令长度至少 8 位".into()).into());
    }
    if !st.setup_tokens.consume(&req.token) {
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "初始化令牌无效或已过期" })),
        )
            .into_response());
    }

    let hash = hash_passphrase(pass).map_err(|e| CoreError::Crypto(e.to_string()))?;
    let dev_name = infer_device_name(&headers, req.device_name);
    let dev_kind = infer_device_kind(&headers, "web");
    let native = is_native_client(&headers);
    let ip = client_ip(&headers);
    let now = Utc::now().timestamp_millis();

    let (session_token, device_id, recovery_codes) = {
        let mut db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        if is_initialized(db.conn()).map_err(|e| CoreError::Crypto(e.to_string()))? {
            return Err(CoreError::InvalidInput("实例已完成初始化".into()).into());
        }
        let tx = db.conn_mut().transaction()?;
        tx.execute(
            "INSERT INTO auth_config (id, passphrase_hash, totp_secret_enc, totp_enabled, updated_at)
             VALUES (1, ?1, NULL, 0, ?2)",
            params![&hash, now],
        )?;
        ensure_owner_user(&tx, &hash, None, false)
            .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let codes = generate_and_store_recovery_codes_for_user(&tx, OWNER_USER_ID, 10)
            .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let (tok, dev_id) =
            create_session_for_user(&tx, OWNER_USER_ID, &dev_name, dev_kind, SESSION_TTL_DAYS)
                .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let _ = record_audit_for_user(
            &tx,
            Some(OWNER_USER_ID),
            "完成实例初始化并创建会话",
            Some(&dev_id),
            Some(&ip),
            true,
        );
        tx.commit()?;
        (tok, dev_id, codes)
    };

    let cookie = build_session_cookie(&session_token, &headers, SESSION_TTL_DAYS * 86_400);
    let mut body = json!({
        "ok": true,
        "device_id": device_id,
        "recovery_codes": recovery_codes,
    });
    if native {
        body["session_token"] = json!(session_token);
    }
    Ok(with_cookie(StatusCode::OK, cookie, body))
}

#[derive(Deserialize)]
pub struct LoginPassphraseReq {
    #[serde(default)]
    pub username: Option<String>,
    pub passphrase: String,
    pub totp_code: Option<String>,
    pub device_name: Option<String>,
    #[serde(default)]
    pub captcha_token: Option<String>,
}

pub async fn login_passphrase(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<LoginPassphraseReq>,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    let keys = rate_keys(&ip, req.username.as_deref());
    let key_refs: Vec<&str> = keys.iter().map(String::as_str).collect();

    if let Some(wait_secs) = st.rate_limiter.check_locked_any(key_refs.iter().copied()) {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": format!("连续失败次数过多，请 {wait_secs} 秒后再试") })),
        )
            .into_response());
    }
    if st.rate_limiter.global_exceeded() {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "登录尝试过于频繁，请稍后再试" })),
        )
            .into_response());
    }
    if !st.captcha.consume_token(req.captcha_token.as_deref()) {
        return Ok((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "请先完成行为验证码", "code": "CAPTCHA_REQUIRED" })),
        )
            .into_response());
    }

    let dev_name = infer_device_name(&headers, req.device_name);
    let dev_kind = infer_device_kind(&headers, "web");
    let native = is_native_client(&headers);

    let user = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        if !is_initialized(db.conn()).map_err(|e| CoreError::Crypto(e.to_string()))? {
            return Err(CoreError::InvalidInput("实例尚未初始化".into()).into());
        }
        match find_user_for_login(db.conn(), req.username.as_deref()) {
            Ok(u) => u,
            Err(motely_auth::AuthError::InvalidInput(msg)) if msg.contains("停用") => {
                return Ok((StatusCode::UNAUTHORIZED, Json(json!({ "error": msg }))).into_response());
            }
            Err(motely_auth::AuthError::InvalidInput(msg)) => {
                return Err(CoreError::InvalidInput(msg).into());
            }
            Err(e) => return Err(CoreError::Crypto(e.to_string()).into()),
        }
    };

    let Some(user) = user else {
        st.rate_limiter.record_failure_many(key_refs.iter().copied());
        if let Ok(db) = st.core.db().lock() {
            let _ = record_audit_for_user(
                db.conn(),
                None,
                "登录被拒：成员账号不存在或已停用",
                None,
                Some(&ip),
                false,
            );
        }
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "账号或访问口令错误" })),
        )
            .into_response());
    };

    if user.status != "active" {
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "该账号已被空间管理员停用" })),
        )
            .into_response());
    }

    let ok_pass = verify_passphrase(req.passphrase.trim(), &user.passphrase_hash)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    if !ok_pass {
        st.rate_limiter.record_failure_many(key_refs.iter().copied());
        if let Ok(db) = st.core.db().lock() {
            let _ = record_audit_for_user(
                db.conn(),
                Some(&user.id),
                "登录被拒：访问口令错误",
                None,
                Some(&ip),
                false,
            );
        }
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "账号或访问口令错误" })),
        )
            .into_response());
    }

    if user.totp_enabled {
        let Some(code) = req.totp_code.as_deref().filter(|s| !s.trim().is_empty()) else {
            return Ok((
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "请输入 6 位动态验证码", "totp_required": true })),
            )
                .into_response());
        };
        let secret_enc = user
            .totp_secret_enc
            .as_deref()
            .ok_or_else(|| CoreError::Crypto("缺少 TOTP 密钥".into()))?;
        let secret = decrypt_totp_secret(&st.core.storage_key(), secret_enc)
            .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let now_sec = Utc::now().timestamp() as u64;
        if !verify_code(&secret, code, now_sec).map_err(|e| CoreError::Crypto(e.to_string()))? {
            st.rate_limiter.record_failure_many(key_refs.iter().copied());
            if let Ok(db) = st.core.db().lock() {
                let _ = record_audit_for_user(
                    db.conn(),
                    Some(&user.id),
                    "登录被拒：TOTP 动态码错误",
                    None,
                    Some(&ip),
                    false,
                );
            }
            return Ok((
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "动态验证码无效", "totp_required": true })),
            )
                .into_response());
        }
    }

    st.rate_limiter.record_success_many(key_refs.iter().copied());
    let (token, device_id) = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (tok, dev_id) =
            create_session_for_user(db.conn(), &user.id, &dev_name, dev_kind, SESSION_TTL_DAYS)
                .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let _ = record_audit_for_user(
            db.conn(),
            Some(&user.id),
            if user.totp_enabled {
                "访问口令 + TOTP 登录"
            } else {
                "访问口令登录"
            },
            Some(&dev_id),
            Some(&ip),
            true,
        );
        (tok, dev_id)
    };

    let cookie = build_session_cookie(&token, &headers, SESSION_TTL_DAYS * 86_400);
    let public_user = PublicUserInfo::from(&user);
    let mut body = json!({ "ok": true, "device_id": device_id, "user": public_user });
    if native {
        body["session_token"] = json!(token);
    }
    Ok(with_cookie(StatusCode::OK, cookie, body))
}

#[derive(Deserialize)]
pub struct LoginRecoveryReq {
    #[serde(default)]
    pub username: Option<String>,
    pub code: String,
    pub device_name: Option<String>,
    #[serde(default)]
    pub captcha_token: Option<String>,
}

pub async fn login_recovery(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<LoginRecoveryReq>,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    let keys = rate_keys(&ip, req.username.as_deref());
    let key_refs: Vec<&str> = keys.iter().map(String::as_str).collect();
    if let Some(wait_secs) = st.rate_limiter.check_locked_any(key_refs.iter().copied()) {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": format!("连续失败次数过多，请 {wait_secs} 秒后再试") })),
        )
            .into_response());
    }
    if st.rate_limiter.global_exceeded() {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "登录尝试过于频繁，请稍后再试" })),
        )
            .into_response());
    }
    if !st.captcha.consume_token(req.captcha_token.as_deref()) {
        return Ok((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "请先完成行为验证码", "code": "CAPTCHA_REQUIRED" })),
        )
            .into_response());
    }

    let dev_name = infer_device_name(&headers, req.device_name);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let user = match find_user_for_login(db.conn(), req.username.as_deref()) {
        Ok(u) => u,
        Err(motely_auth::AuthError::InvalidInput(msg)) if msg.contains("停用") => {
            return Ok((StatusCode::UNAUTHORIZED, Json(json!({ "error": msg }))).into_response());
        }
        Err(motely_auth::AuthError::InvalidInput(msg)) => {
            return Err(CoreError::InvalidInput(msg).into());
        }
        Err(e) => return Err(CoreError::Crypto(e.to_string()).into()),
    };
    let Some(user) = user else {
        st.rate_limiter.record_failure_many(key_refs.iter().copied());
        let _ = record_audit_for_user(db.conn(), None, "登录被拒：成员账号不存在或已停用", None, Some(&ip), false);
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "恢复码无效或已使用" })),
        )
            .into_response());
    };
    let redeemed = redeem_recovery_code_for_user(db.conn(), &user.id, &req.code)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    if !redeemed {
        st.rate_limiter.record_failure_many(key_refs.iter().copied());
        let _ = record_audit_for_user(
            db.conn(),
            Some(&user.id),
            "登录被拒：无效恢复码",
            None,
            Some(&ip),
            false,
        );
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "恢复码无效或已使用" })),
        )
            .into_response());
    }

    st.rate_limiter.record_success_many(key_refs.iter().copied());
    let native = is_native_client(&headers);
    let (token, device_id) =
        create_session_for_user(db.conn(), &user.id, &dev_name, "recovery", SESSION_TTL_DAYS)
            .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&user.id),
        "使用一次性恢复码登录",
        Some(&device_id),
        Some(&ip),
        true,
    );

    let cookie = build_session_cookie(&token, &headers, SESSION_TTL_DAYS * 86_400);
    let public_user = PublicUserInfo::from(&user);
    let mut body = json!({ "ok": true, "device_id": device_id, "user": public_user });
    if native {
        body["session_token"] = json!(token);
    }
    Ok(with_cookie(StatusCode::OK, cookie, body))
}

pub async fn logout(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let _ = delete_session(db.conn(), &session.token);
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "退出登录",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    let clear_cookie = build_session_cookie("", &headers, 0);
    Ok(with_cookie(StatusCode::OK, clear_cookie, json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct StepUpReq {
    pub passphrase: String,
}

pub async fn step_up(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<StepUpReq>,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let stored_hash: String = if let Some(u) = get_user_by_id(db.conn(), &session.user_id)
        .map_err(|e| CoreError::Crypto(e.to_string()))?
    {
        u.passphrase_hash
    } else if session.is_owner() {
        db.conn()
            .query_row("SELECT passphrase_hash FROM auth_config WHERE id = 1", [], |r| r.get(0))?
    } else {
        return Err(CoreError::NotFound("当前用户不存在".into()).into());
    };
    if !verify_passphrase(req.passphrase.trim(), &stored_hash)
        .map_err(|e| CoreError::Crypto(e.to_string()))?
    {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            "二次验证失败",
            Some(&session.device_id),
            Some(&ip),
            false,
        );
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "访问口令错误" })),
        )
            .into_response());
    }
    refresh_step_up(db.conn(), &session.token)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "通过敏感操作二次验证",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })).into_response())
}

#[derive(Deserialize)]
pub struct ChangePassphraseReq {
    pub new_passphrase: String,
}

pub async fn change_passphrase(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<ChangePassphraseReq>,
) -> Result<Response, ApiError> {
    crate::demo::reject_demo("修改访问口令")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    let next = req.new_passphrase.trim();
    if next.len() < 8 {
        return Err(CoreError::InvalidInput("新访问口令至少 8 位".into()).into());
    }
    // 强度下限：口令是唯一凭据时（未开启 TOTP），熵不足等于敞开大门。
    // 40 bit 的下限对应「约 10^12 种组合」，配合 Argon2id 与登录限速已不可穷举。
    let bits = estimate_passphrase_bits(next);
    if bits < MIN_PASSPHRASE_BITS {
        return Err(CoreError::InvalidInput(format!(
            "新访问口令强度不足（约 {bits:.0} bit，需 ≥ {MIN_PASSPHRASE_BITS:.0} bit）。建议使用 4 个以上随机单词，例如 sunny-otter-maple-river-4821"
        ))
        .into());
    }
    let hash = hash_passphrase(next).map_err(|e| CoreError::Crypto(e.to_string()))?;
    let now = Utc::now().timestamp_millis();
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    update_user_passphrase(db.conn(), &session.user_id, &hash)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    if session.user_id == OWNER_USER_ID {
        db.conn().execute(
            "UPDATE auth_config SET passphrase_hash = ?1, updated_at = ?2 WHERE id = 1",
            params![hash, now],
        )?;
    }
    db.conn().execute(
        "DELETE FROM sessions WHERE user_id = ?1 AND device_id != ?2",
        params![&session.user_id, &session.device_id],
    )?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "修改访问口令",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })).into_response())
}

pub async fn totp_setup(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    crate::demo::reject_demo("开启两步验证")?;
    let secret = generate_secret_base32();
    let domain = resolve_public_domain(st.public_domain.as_deref(), &headers)
        .map(|h| strip_port(&h).to_string())
        .unwrap_or_else(|| "Motely".into());
    let account = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        match get_user_by_id(db.conn(), &session.user_id).ok().flatten() {
            Some(u) => format!("{}@{domain}", u.username),
            None => domain,
        }
    };
    let uri = otpauth_uri(&secret, "Motely", &account);
    st.pending_totp
        .lock()
        .unwrap()
        .insert(session.user_id.clone(), secret.clone());
    Ok(Json(json!({ "secret": secret, "otpauth_uri": uri })))
}

#[derive(Deserialize)]
pub struct TotpConfirmReq {
    pub code: String,
}

pub async fn totp_confirm(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<TotpConfirmReq>,
) -> Result<Response, ApiError> {
    crate::demo::reject_demo("开启两步验证")?;
    let secret = st
        .pending_totp
        .lock()
        .unwrap()
        .get(&session.user_id)
        .cloned()
        .ok_or_else(|| CoreError::InvalidInput("请先生成 TOTP 密钥".into()))?;
    let now_sec = Utc::now().timestamp() as u64;
    if !verify_code(&secret, &req.code, now_sec).map_err(|e| CoreError::Crypto(e.to_string()))? {
        return Ok((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "6 位验证码不匹配，请核对手机时间与密钥" })),
        )
            .into_response());
    }
    let enc = encrypt_totp_secret(&st.core.storage_key(), &secret)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let now = Utc::now().timestamp_millis();
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    update_user_totp(db.conn(), &session.user_id, Some(&enc), true)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    if session.user_id == OWNER_USER_ID {
        db.conn().execute(
            "UPDATE auth_config SET totp_secret_enc = ?1, totp_enabled = 1, updated_at = ?2 WHERE id = 1",
            params![enc, now],
        )?;
    }
    st.pending_totp.lock().unwrap().remove(&session.user_id);
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "启用 TOTP 两步验证",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })).into_response())
}

pub async fn totp_disable(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    crate::demo::reject_demo("关闭两步验证")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    let now = Utc::now().timestamp_millis();
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    update_user_totp(db.conn(), &session.user_id, None, false)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    if session.user_id == OWNER_USER_ID {
        db.conn().execute(
            "UPDATE auth_config SET totp_secret_enc = NULL, totp_enabled = 0, updated_at = ?1 WHERE id = 1",
            params![now],
        )?;
    }
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "关闭 TOTP 两步验证",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })).into_response())
}

#[derive(Deserialize)]
pub struct PairStartReq {
    pub device_name: Option<String>,
}

pub async fn pair_start(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairStartReq>,
) -> impl IntoResponse {
    let name = infer_device_name(&headers, req.device_name);
    let ip = client_ip(&headers);
    Json(st.pairing.start(&name, &ip))
}

pub async fn pair_poll(
    State(st): State<AppState>,
    Path(pair_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    match st.pairing.poll(&pair_id) {
        PairPollResult::Pending { expires_in_secs } => {
            Json(json!({ "status": "pending", "expires_in_secs": expires_in_secs })).into_response()
        }
        PairPollResult::Expired => Json(json!({ "status": "expired" })).into_response(),
        PairPollResult::Approved { session_token } => {
            let cookie = build_session_cookie(&session_token, &headers, SESSION_TTL_DAYS * 86_400);
            let mut body = json!({ "status": "approved" });
            if is_native_client(&headers) {
                body["session_token"] = json!(session_token);
            }
            with_cookie(StatusCode::OK, cookie, body)
        }
    }
}

#[derive(Deserialize)]
pub struct PairCodeReq {
    pub code: String,
}

pub async fn pair_lookup(
    State(st): State<AppState>,
    Json(req): Json<PairCodeReq>,
) -> Result<impl IntoResponse, ApiError> {
    let info = st
        .pairing
        .lookup_by_code(&req.code)
        .ok_or_else(|| CoreError::NotFound("配对码不存在或已过期".into()))?;
    Ok(Json(info))
}

pub async fn pair_approve(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<PairCodeReq>,
) -> Result<Response, ApiError> {
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    let lookup = st
        .pairing
        .lookup_by_code(&req.code)
        .ok_or_else(|| CoreError::NotFound("配对码不存在或已过期".into()))?;
    let ip = client_ip(&headers);

    let new_token = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (tok, new_dev_id) = create_session_for_user(
            db.conn(),
            &session.user_id,
            &lookup.device_name,
            "paired",
            SESSION_TTL_DAYS,
        )
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!("批准新设备配对：{} ({new_dev_id})", lookup.device_name),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
        tok
    };

    let approved = st
        .pairing
        .approve(&req.code, new_token)
        .ok_or_else(|| CoreError::NotFound("配对请求已过期".into()))?;
    Ok(Json(approved).into_response())
}

pub async fn get_devices(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let list = list_devices_for_user(db.conn(), &session.user_id)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    Ok(Json(json!({
        "current_device_id": session.device_id,
        "devices": list,
    })))
}

pub async fn remove_device(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(device_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if device_id == session.device_id {
        return Err(CoreError::InvalidInput("不能吊销当前正在使用的设备".into()).into());
    }
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    revoke_device_for_user(db.conn(), &session.user_id, session.is_owner(), &device_id)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("吊销设备：{device_id}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn recovery_status(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let (remaining, total) = remaining_recovery_codes_for_user(db.conn(), &session.user_id)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    Ok(Json(json!({ "remaining": remaining, "total": total })))
}

pub async fn recovery_regenerate(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    crate::demo::reject_demo("重新生成恢复码")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    let ip = client_ip(&headers);
    let mut db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let tx = db.conn_mut().transaction()?;
    let codes = generate_and_store_recovery_codes_for_user(&tx, &session.user_id, 10)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let _ = record_audit_for_user(
        &tx,
        Some(&session.user_id),
        "重新生成恢复码",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    tx.commit()?;
    Ok(Json(json!({ "recovery_codes": codes })).into_response())
}

pub async fn get_capture_tokens(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let list = list_capture_tokens_for_user(db.conn(), &session.user_id)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    Ok(Json(list))
}

#[derive(Deserialize)]
pub struct CreateCaptureTokenReq {
    pub name: String,
}

pub async fn add_capture_token(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<CreateCaptureTokenReq>,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        if let Ok(db) = st.core.db().lock() {
            let _ = record_audit_for_user(
                db.conn(),
                Some(&session.user_id),
                "拦截未二次验证的速记 Token 创建请求",
                Some(&session.device_id),
                Some(&ip),
                false,
            );
        }
        return Ok(step_up_required());
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(CoreError::InvalidInput("速记 Token 名称不能为空".into()).into());
    }
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let (info, plain) = create_capture_token_for_user(db.conn(), &session.user_id, name)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("创建速记 Token：{name}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok((StatusCode::CREATED, Json(json!({ "info": info, "token": plain }))).into_response())
}

pub async fn remove_capture_token(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let deleted = delete_capture_token_for_user(db.conn(), &session.user_id, &id)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    if !deleted {
        return Err(CoreError::NotFound("Token 不存在".into()).into());
    }
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "删除速记 Token",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct CaptureNoteReq {
    pub title: Option<String>,
    pub body_md: String,
}

/// Append-only 速记接口：仅持 Capture Token 可写收件箱，无权读取任何数据
pub async fn append_capture(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CaptureNoteReq>,
) -> Result<Response, ApiError> {
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let ip = client_ip(&headers);
    let tok_info = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        verify_capture_token_with_user(db.conn(), &bearer)
            .ok()
            .flatten()
    };

    let Some((token_id, cap_user_id)) = tok_info else {
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "速记 Token 无效" })),
        )
            .into_response());
    };

    let title = req
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("速记 {}", Utc::now().format("%m-%d %H:%M")));

    let is_owner = cap_user_id == OWNER_USER_ID;
    let note = st.core.create_note_for_user(
        &cap_user_id,
        is_owner,
        CreateNoteInput {
            notebook_id: Some("inbox".into()),
            title,
            body_md: req.body_md,
            pinned: false,
            ..Default::default()
        },
    )?;

    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&cap_user_id),
            &format!("通过速记 Token 写入收件箱 ({token_id})"),
            None,
            Some(&ip),
            true,
        );
    }

    Ok((StatusCode::CREATED, Json(json!({ "id": note.id, "notebook_id": "inbox" }))).into_response())
}

pub async fn get_audit_log(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let list = list_audit_for_user(db.conn(), &session.user_id, session.is_owner(), 50)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    Ok(Json(list))
}

pub type PendingTotp = Arc<Mutex<HashMap<String, String>>>;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn resolve_public_domain_prefers_configured_then_forwarded_then_host() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-host", HeaderValue::from_static("proxy.example.com, internal.local"));
        h.insert(header::HOST, HeaderValue::from_static("127.0.0.1:8080"));

        assert_eq!(
            resolve_public_domain(Some("custom.domain.tld"), &h).as_deref(),
            Some("custom.domain.tld")
        );
        assert_eq!(
            resolve_public_domain(None, &h).as_deref(),
            Some("proxy.example.com")
        );

        h.remove("x-forwarded-host");
        assert_eq!(
            resolve_public_domain(None, &h).as_deref(),
            Some("127.0.0.1:8080")
        );
    }

    #[test]
    fn resolve_public_domain_rejects_invalid_hosts_and_strips_port() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-host", HeaderValue::from_static("bad host/<script>"));
        h.insert(header::HOST, HeaderValue::from_static("notes.example.com:8443"));

        assert_eq!(
            resolve_public_domain(None, &h).as_deref(),
            Some("notes.example.com:8443")
        );
        assert_eq!(strip_port("notes.example.com:8443"), "notes.example.com");
        assert_eq!(strip_port("[::1]:8080"), "[::1]:8080");
    }

    #[test]
    fn infer_device_name_and_kind_for_native_clients() {
        let mut h = HeaderMap::new();
        h.insert("x-motely-client", HeaderValue::from_static("native"));
        h.insert("x-motely-platform", HeaderValue::from_static("macos"));
        assert_eq!(infer_device_kind(&h, "web"), "desktop");
        assert_eq!(infer_device_name(&h, None), "Mac · Desktop");

        h.insert("x-motely-device-name", HeaderValue::from_static("MacBook Pro"));
        assert_eq!(infer_device_name(&h, None), "MacBook Pro");

        h.insert("x-motely-platform", HeaderValue::from_static("harmonyos"));
        assert_eq!(infer_device_kind(&h, "web"), "mobile");
    }

    async fn call_router(
        app: &mut axum::Router,
        req: axum::http::Request<axum::body::Body>,
    ) -> (StatusCode, HeaderMap, serde_json::Value) {
        use tower::Service;
        std::future::poll_fn(|cx| {
            <axum::Router as Service<axum::http::Request<axum::body::Body>>>::poll_ready(app, cx)
        })
        .await
        .unwrap();
        let res = <axum::Router as Service<axum::http::Request<axum::body::Body>>>::call(app, req)
            .await
            .unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let json: serde_json::Value =
            serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
        (status, headers, json)
    }

    #[tokio::test]
    async fn native_bearer_auth_and_web_cookie_auth_both_work() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!("motely-srv-test-{nanos}-{}", std::process::id()));
        let core = motely_core::MotelyCore::open(&tmp, None).unwrap();
        let setup = motely_auth::setup::SetupTokenManager::new();
        let setup_token = setup.current_or_create();
        let mut app = crate::router::build_router(core, None, setup, None);

        // 1. 原生客户端完成初始化，返回 session_token 且不破坏 Cookie
        let finish_req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/setup/finish")
            .header("content-type", "application/json")
            .header("x-motely-client", "native")
            .header("x-motely-platform", "macos")
            .body(axum::body::Body::from(
                json!({ "token": setup_token, "passphrase": "correct-horse-battery" }).to_string(),
            ))
            .unwrap();
        let (st, _h, body) = call_router(&mut app, finish_req).await;
        assert_eq!(st, StatusCode::OK);
        let native_tok = body["session_token"].as_str().expect("native should receive session_token").to_string();
        assert!(!native_tok.is_empty());

        // 2. 使用 Bearer Token 访问受保护路由 /api/notebooks
        let nb_req = axum::http::Request::builder()
            .method("GET")
            .uri("/api/notebooks")
            .header(header::AUTHORIZATION, format!("Bearer {native_tok}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, _body) = call_router(&mut app, nb_req).await;
        assert_eq!(st, StatusCode::OK);

        // 3. Web 端登录不返回 session_token，仅签发 Cookie 且 Cookie 鉴权正常
        let captcha_tok = solve_captcha_for_test(&mut app).await;
        let web_login = axum::http::Request::builder()
            .method("POST")
            .uri("/api/auth/passphrase")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "passphrase": "correct-horse-battery", "captcha_token": captcha_tok }).to_string(),
            ))
            .unwrap();
        let (st, hdrs, body) = call_router(&mut app, web_login).await;
        assert_eq!(st, StatusCode::OK);
        assert!(body.get("session_token").is_none());
        let set_cookie = hdrs.get(header::SET_COOKIE).unwrap().to_str().unwrap().to_string();
        let cookie_kv = set_cookie.split(';').next().unwrap().to_string();

        let web_nb = axum::http::Request::builder()
            .method("GET")
            .uri("/api/notebooks")
            .header(header::COOKIE, cookie_kv)
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, _body) = call_router(&mut app, web_nb).await;
        assert_eq!(st, StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// 笔记本接口走 HTTP 全链路：新建、改名与清空回退、列表下发、删除与内置保护
    #[tokio::test]
    async fn notebook_routes_create_rename_list_and_delete() {
        async fn put_notebook(
            app: &mut axum::Router,
            token: &str,
            id: &str,
            body: serde_json::Value,
        ) -> (StatusCode, serde_json::Value) {
            let req = axum::http::Request::builder()
                .method("PUT")
                .uri(format!("/api/notebooks/{id}"))
                .header("content-type", "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(axum::body::Body::from(body.to_string()))
                .unwrap();
            let (st, _h, json) = call_router(app, req).await;
            (st, json)
        }

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!("motely-nb-test-{nanos}-{}", std::process::id()));
        let core = motely_core::MotelyCore::open(&tmp, None).unwrap();
        let setup = motely_auth::setup::SetupTokenManager::new();
        let setup_token = setup.current_or_create();
        let mut app = crate::router::build_router(core, None, setup, None);

        let finish_req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/setup/finish")
            .header("content-type", "application/json")
            .header("x-motely-client", "native")
            .body(axum::body::Body::from(
                json!({ "token": setup_token, "passphrase": "correct-horse-battery" }).to_string(),
            ))
            .unwrap();
        let (st, _h, body) = call_router(&mut app, finish_req).await;
        assert_eq!(st, StatusCode::OK);
        let token = body["session_token"].as_str().unwrap().to_string();

        // 改名成功：默认名保留，自定义名单独下发
        let (st, body) = put_notebook(&mut app, &token, "work", json!({ "name": " 项目 " })).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["custom_name"], "项目");
        assert_eq!(body["name"], "工作");

        // 列表接口带出自定义名
        let list_req = axum::http::Request::builder()
            .method("GET")
            .uri("/api/notebooks")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, list) = call_router(&mut app, list_req).await;
        assert_eq!(st, StatusCode::OK);
        let work = list
            .as_array()
            .unwrap()
            .iter()
            .find(|nb| nb["id"] == "work")
            .unwrap();
        assert_eq!(work["custom_name"], "项目");

        // null 恢复默认名：字段不再下发
        let (st, body) = put_notebook(&mut app, &token, "work", json!({ "name": null })).await;
        assert_eq!(st, StatusCode::OK);
        assert!(body.get("custom_name").is_none());

        // 共享空间不在白名单
        let (st, _body) = put_notebook(&mut app, &token, "family", json!({ "name": "家" })).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 超过 40 个字符拒绝
        let too_long = "长".repeat(41);
        let (st, _body) = put_notebook(&mut app, &token, "life", json!({ "name": too_long })).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 新建自建笔记本：201，归属当前用户，排在末尾
        let create_req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/notebooks")
            .header("content-type", "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::from(json!({ "name": " 旅行 " }).to_string()))
            .unwrap();
        let (st, _h, created) = call_router(&mut app, create_req).await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(created["name"], "旅行");
        assert!(created["owner_id"].is_string());
        let new_id = created["id"].as_str().unwrap().to_string();

        // 同名再次新建被拒
        let dup_req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/notebooks")
            .header("content-type", "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::from(json!({ "name": "旅行" }).to_string()))
            .unwrap();
        let (st, _h, _body) = call_router(&mut app, dup_req).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 列表末尾就是刚建的笔记本
        let list_req = axum::http::Request::builder()
            .method("GET")
            .uri("/api/notebooks")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, list) = call_router(&mut app, list_req).await;
        assert_eq!(st, StatusCode::OK);
        let arr = list.as_array().unwrap();
        assert_eq!(arr.last().unwrap()["id"], new_id.as_str());

        // 内置笔记本不可删；自建的可删且返回 204
        let del_builtin = axum::http::Request::builder()
            .method("DELETE")
            .uri("/api/notebooks/work")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, _body) = call_router(&mut app, del_builtin).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let del_req = axum::http::Request::builder()
            .method("DELETE")
            .uri(format!("/api/notebooks/{new_id}"))
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, _body) = call_router(&mut app, del_req).await;
        assert_eq!(st, StatusCode::NO_CONTENT);

        let list_after = axum::http::Request::builder()
            .method("GET")
            .uri("/api/notebooks")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, list) = call_router(&mut app, list_after).await;
        assert_eq!(st, StatusCode::OK);
        assert!(!list
            .as_array()
            .unwrap()
            .iter()
            .any(|nb| nb["id"] == new_id.as_str()));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    pub(crate) async fn solve_captcha_for_test(app: &mut axum::Router) -> String {
        let cap_req = axum::http::Request::builder()
            .method("GET")
            .uri("/api/auth/captcha")
            .body(axum::body::Body::empty())
            .unwrap();
        let (st, _h, cap_body) = call_router(app, cap_req).await;
        assert_eq!(st, StatusCode::OK);

        let challenge_id = cap_body["challenge_id"].as_str().unwrap().to_string();
        let bg_data = cap_body["bg_image"].as_str().unwrap();
        let b64 = bg_data.strip_prefix("data:image/png;base64,").unwrap();
        let png_bytes = decode_base64_for_test(b64);
        let img = image::load_from_memory(&png_bytes).unwrap().to_rgba8();

        let mut min_x = u32::MAX;
        for (x, _y, px) in img.enumerate_pixels() {
            if px.0 == [244, 61, 63, 210] && x < min_x {
                min_x = x;
            }
        }
        assert!(min_x != u32::MAX, "should locate puzzle notch in bg_image");
        let target_x = (min_x as i32) - 2;

        let mut trail = Vec::new();
        for i in 0..=8 {
            let ratio = i as f64 / 8.0;
            trail.push(json!({
                "x": (target_x as f64) * ratio,
                "y": if i % 2 == 0 { 1.0 } else { -1.0 },
                "t": i * 35,
            }));
        }

        let verify_req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/auth/captcha/verify")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({
                    "challenge_id": challenge_id,
                    "x": target_x,
                    "duration_ms": 280,
                    "trail": trail,
                })
                .to_string(),
            ))
            .unwrap();
        let (st, _h, ver_body) = call_router(app, verify_req).await;
        assert_eq!(st, StatusCode::OK);
        ver_body["captcha_token"].as_str().unwrap().to_string()
    }

    fn decode_base64_for_test(input: &str) -> Vec<u8> {
        let val = |c: u8| -> Option<u32> {
            match c {
                b'A'..=b'Z' => Some((c - b'A') as u32),
                b'a'..=b'z' => Some((c - b'a' + 26) as u32),
                b'0'..=b'9' => Some((c - b'0' + 52) as u32),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            }
        };
        let bytes = input.as_bytes();
        let mut out = Vec::new();
        for chunk in bytes.chunks(4) {
            if chunk.len() < 2 {
                break;
            }
            let a = val(chunk[0]).unwrap();
            let b = val(chunk[1]).unwrap();
            out.push(((a << 2) | (b >> 4)) as u8);
            if chunk.len() > 2 && chunk[2] != b'=' {
                let c = val(chunk[2]).unwrap();
                out.push((((b & 0x0f) << 4) | (c >> 2)) as u8);
                if chunk.len() > 3 && chunk[3] != b'=' {
                    let d = val(chunk[3]).unwrap();
                    out.push((((c & 0x03) << 6) | d) as u8);
                }
            }
        }
        out
    }

    #[tokio::test]
    async fn login_requires_behavior_captcha_and_blocks_replay() {
        let tmp = std::env::temp_dir().join(format!("motely_captcha_test_{}", uuid::Uuid::new_v4()));
        let core = motely_core::MotelyCore::open(&tmp, None).unwrap();
        let setup_tokens = motely_auth::setup::SetupTokenManager::new();
        let setup_token = setup_tokens.current_or_create();
        let mut app = crate::router::build_router(core, None, setup_tokens, None);

        let finish_req = axum::http::Request::builder()
            .method("POST")
            .uri("/api/setup/finish")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "token": setup_token, "passphrase": "correct-horse-battery" }).to_string(),
            ))
            .unwrap();
        let (st, _h, _) = call_router(&mut app, finish_req).await;
        assert_eq!(st, StatusCode::OK);

        // 1. 缺失 captcha_token 时，/api/auth/passphrase 与 /api/auth/recovery 均被 403 拒绝
        let no_cap_pass = axum::http::Request::builder()
            .method("POST")
            .uri("/api/auth/passphrase")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "passphrase": "correct-horse-battery" }).to_string(),
            ))
            .unwrap();
        let (st, _h, body) = call_router(&mut app, no_cap_pass).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "CAPTCHA_REQUIRED");

        let no_cap_rec = axum::http::Request::builder()
            .method("POST")
            .uri("/api/auth/recovery")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "code": "AAAA-BBBB" }).to_string(),
            ))
            .unwrap();
        let (st, _h, body) = call_router(&mut app, no_cap_rec).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "CAPTCHA_REQUIRED");

        // 2. 完成滑块验证后拿到一次性 token，首次登录成功；同一 token 重放被拒绝
        let captcha_tok = solve_captcha_for_test(&mut app).await;
        let ok_login = axum::http::Request::builder()
            .method("POST")
            .uri("/api/auth/passphrase")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "passphrase": "correct-horse-battery", "captcha_token": captcha_tok }).to_string(),
            ))
            .unwrap();
        let (st, _h, _) = call_router(&mut app, ok_login).await;
        assert_eq!(st, StatusCode::OK);

        let replay_login = axum::http::Request::builder()
            .method("POST")
            .uri("/api/auth/passphrase")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "passphrase": "correct-horse-battery", "captcha_token": captcha_tok }).to_string(),
            ))
            .unwrap();
        let (st, _h, body) = call_router(&mut app, replay_login).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "CAPTCHA_REQUIRED");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
