use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, Request, Response, StatusCode};
use axum::middleware::Next;
use axum::response::IntoResponse;
use axum::Json;
use serde_json::json;

use motely_auth::session::verify_session;

use crate::routes::AppState;

pub const SESSION_COOKIE_NAME: &str = "motely_session";

/// 已通过鉴权的当前会话上下文，由 require_auth 中间件注入请求 Extensions
#[derive(Debug, Clone)]
pub struct AuthedSession {
    pub token: String,
    pub device_id: String,
    pub last_step_up_at: i64,
    pub user_id: String,
    pub role: String,
}

impl AuthedSession {
    pub fn is_owner(&self) -> bool {
        self.role == "owner"
    }
}

/// 从 Cookie 头提取 motely_session 值
pub fn extract_session_cookie(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some(val) = trimmed.strip_prefix(&format!("{SESSION_COOKIE_NAME}=")) {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

/// 从 Authorization: Bearer <token> 头提取会话令牌
pub fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let (scheme, token) = raw.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let trimmed = token.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// 统一提取会话令牌：Cookie 优先（Web 浏览器），其次 Authorization Bearer（原生客户端）
pub fn extract_session_token(headers: &HeaderMap) -> Option<String> {
    extract_session_cookie(headers).or_else(|| extract_bearer_token(headers))
}

/// 判断请求是否处于 HTTPS（直接 TLS 或经反向代理 X-Forwarded-Proto: https）
pub fn is_https_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("https"))
        .unwrap_or(false)
}

/// 构造会话 Set-Cookie（HTTP 本地/内网不加 Secure，避免浏览器拒收；HTTPS 自动附带 Secure）
pub fn build_session_cookie(token: &str, headers: &HeaderMap, max_age_secs: i64) -> String {
    let secure = if is_https_request(headers) { "; Secure" } else { "" };
    format!(
        "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age_secs}{secure}"
    )
}

/// 强制鉴权中间件：保护所有核心笔记、附件、设置与设备管理接口
pub async fn require_auth(
    State(st): State<AppState>,
    mut req: Request<Body>,
    next: Next,
) -> Response<Body> {
    let Some(token) = extract_session_token(req.headers()) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "未登录或会话已失效", "code": "UNAUTHORIZED" })),
        )
            .into_response();
    };

    let session_info = {
        let Ok(db) = st.core.db().lock() else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        verify_session(db.conn(), &token).ok().flatten()
    };

    let Some(info) = session_info else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "会话已失效或设备已被吊销", "code": "UNAUTHORIZED" })),
        )
            .into_response();
    };

    req.extensions_mut().insert(AuthedSession {
        token,
        device_id: info.device_id,
        last_step_up_at: info.last_step_up_at,
        user_id: info.user_id,
        role: info.role,
    });
    next.run(req).await
}

/// 统一安全响应头（不覆盖附件接口自带的更严格 sandbox CSP）
pub async fn security_headers(req: Request<Body>, next: Next) -> Response<Body> {
    let mut res = next.run(req).await;
    let headers = res.headers_mut();

    headers
        .entry(header::X_CONTENT_TYPE_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("nosniff"));
    headers
        .entry(header::X_FRAME_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("DENY"));
    headers
        .entry(header::REFERRER_POLICY)
        .or_insert_with(|| HeaderValue::from_static("no-referrer"));
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert_with(|| {
            HeaderValue::from_static(
                "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'",
            )
        });

    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_session_token_supports_cookie_and_bearer_with_cookie_priority() {
        let mut h = HeaderMap::new();
        assert_eq!(extract_session_token(&h), None);

        h.insert(header::AUTHORIZATION, HeaderValue::from_static("bearer tok_native_123"));
        assert_eq!(extract_session_token(&h).as_deref(), Some("tok_native_123"));

        h.insert(header::COOKIE, HeaderValue::from_static("foo=bar; motely_session=tok_cookie_456"));
        assert_eq!(extract_session_token(&h).as_deref(), Some("tok_cookie_456"));

        let mut bad = HeaderMap::new();
        bad.insert(header::AUTHORIZATION, HeaderValue::from_static("Basic abc"));
        assert_eq!(extract_session_token(&bad), None);
    }
}
