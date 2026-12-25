use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use motely_auth::audit::record_audit_for_user;
use motely_auth::family::{get_user_by_id, OWNER_USER_ID};
use motely_auth::mcp::{
    create_mcp_token_for_user, create_note_ai_grant, delete_mcp_token_for_user,
    list_active_note_grants_for_user, list_mcp_tokens_for_user, record_mcp_created_note,
    revoke_all_grants_for_note, revoke_all_shared_grants_for_user, revoke_note_grant_for_user,
    verify_mcp_token_with_user, verify_note_access,
};
use motely_auth::session::is_step_up_valid;
use motely_auth::AuthError;
use motely_core::model::{CoreError, CreateNoteInput, Note, UpdateNoteInput};
use motely_core::search::extract_tags;

use crate::middleware::{extract_bearer_token, is_https_request, AuthedSession};
use crate::routes::auth::{client_ip, step_up_required, STEP_UP_WINDOW_SECS};
use crate::routes::{ApiError, AppState};

#[derive(Debug, Deserialize)]
pub struct CreateMcpTokenReq {
    pub name: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct CreateNoteGrantReq {
    pub ttl_hours: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct McpQuery {
    pub token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

fn map_auth_err(err: AuthError) -> ApiError {
    match err {
        AuthError::InvalidInput(msg) => ApiError(CoreError::InvalidInput(msg)),
        AuthError::Db(e) => ApiError(CoreError::Db(e)),
        other => ApiError(CoreError::Crypto(other.to_string())),
    }
}

pub(crate) fn resolve_base_url(st: &AppState, headers: &HeaderMap) -> Option<String> {
    if let Some(domain) = st
        .public_domain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if domain.starts_with("http://") || domain.starts_with("https://") {
            return Some(domain.trim_end_matches('/').to_string());
        }
        return Some(format!("https://{}", domain.trim_end_matches('/')));
    }
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let scheme = if is_https_request(headers) {
        "https"
    } else {
        "http"
    };
    Some(format!("{scheme}://{host}"))
}

fn build_note_url(base_url: Option<&str>, note_id: &str, grant_token: Option<&str>) -> String {
    let suffix = match grant_token.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tok) => format!("/?note={note_id}&ai_grant={tok}"),
        None => format!("/?note={note_id}"),
    };
    match base_url {
        Some(base) => format!("{base}{suffix}"),
        None => suffix,
    }
}

// ============================================================================
// 受保护的 MCP Token 与单篇笔记授权管理接口（需 Web/客户端会话）
// ============================================================================

pub async fn get_mcp_tokens(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let list = list_mcp_tokens_for_user(db.conn(), &session.user_id).map_err(map_auth_err)?;
    Ok(Json(list))
}

pub async fn add_mcp_token(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<CreateMcpTokenReq>,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        if let Ok(db) = st.core.db().lock() {
            let _ = record_audit_for_user(
                db.conn(),
                Some(&session.user_id),
                "拦截未二次验证的 MCP Token 创建请求",
                Some(&session.device_id),
                Some(&ip),
                false,
            );
        }
        return Ok(step_up_required());
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(CoreError::InvalidInput("MCP Token 名称不能为空".into()).into());
    }
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let (info, plain) =
        create_mcp_token_for_user(db.conn(), &session.user_id, name).map_err(map_auth_err)?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("创建 MCP Token：{name}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok((StatusCode::CREATED, Json(json!({ "info": info, "token": plain }))).into_response())
}

pub async fn remove_mcp_token(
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
    let deleted =
        delete_mcp_token_for_user(db.conn(), &session.user_id, &id).map_err(map_auth_err)?;
    if !deleted {
        return Err(CoreError::NotFound("MCP Token 不存在".into()).into());
    }
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "吊销 MCP Token",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })))
}

pub async fn get_mcp_grants(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let list =
        list_active_note_grants_for_user(db.conn(), &session.user_id).map_err(map_auth_err)?;
    Ok(Json(list))
}

pub async fn remove_mcp_grant(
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
    let revoked =
        revoke_note_grant_for_user(db.conn(), &session.user_id, &id).map_err(map_auth_err)?;
    if !revoked {
        return Err(CoreError::NotFound("授权记录不存在或已撤销".into()).into());
    }
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "撤销 AI 笔记协作授权",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })))
}

pub async fn create_note_grant(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(note_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<impl IntoResponse, ApiError> {
    let note = st
        .core
        .get_note_for_user(&session.user_id, session.is_owner(), &note_id)?;
    if note.is_locked {
        return Err(CoreError::InvalidInput("已上锁的 E2EE 私密笔记禁止签发 AI 协作授权".into()).into());
    }
    if !(note.owner_id == session.user_id
        || note.can_edit
        || (session.is_owner() && note.visibility != "private"))
    {
        return Err(CoreError::Forbidden("无权为该笔记签发 AI 协作链接".into()).into());
    }

    let ttl_ms = if body.iter().any(|b| !b.is_ascii_whitespace()) {
        let req: CreateNoteGrantReq = serde_json::from_slice(&body)
            .map_err(|e| CoreError::InvalidInput(format!("参数格式错误: {e}")))?;
        req.ttl_hours.map(|h| h.saturating_mul(3600 * 1000))
    } else {
        None
    };

    let ip = client_ip(&headers);
    let base_url = resolve_base_url(&st, &headers);
    let (grant, grant_token) = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let res = create_note_ai_grant(db.conn(), &note_id, ttl_ms).map_err(map_auth_err)?;
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!("签发笔记 AI 协作链接：{note_id}"),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
        res
    };
    let note_url = build_note_url(base_url.as_deref(), &note_id, Some(&grant_token));
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "grant": grant,
            "grant_token": grant_token,
            "note_url": note_url,
        })),
    ))
}

pub async fn revoke_all_shared_mcp_grants(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let revoked = revoke_all_shared_grants_for_user(db.conn(), &session.user_id).map_err(map_auth_err)?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        "一键撤销全部 AI 协作链接",
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true, "revoked": revoked })))
}

pub async fn revoke_note_grants(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(note_id): Path<String>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let note = st
        .core
        .get_note_for_user(&session.user_id, session.is_owner(), &note_id)?;
    if !(note.owner_id == session.user_id
        || note.can_edit
        || (session.is_owner() && note.visibility != "private"))
    {
        return Err(CoreError::Forbidden("无权撤销该笔记的 AI 协作授权".into()).into());
    }
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let revoked = revoke_all_grants_for_note(db.conn(), &note_id).map_err(map_auth_err)?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("撤销笔记全部 AI 协作授权：{note_id}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true, "revoked": revoked })))
}

// ============================================================================
// 链接解析 & #AI 标签规范化辅助函数
// ============================================================================

fn extract_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let Some((k, v)) = pair.split_once('=') else {
            continue;
        };
        if k.trim() == key {
            let val = v.trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

/// 解析传入的笔记引用（支持纯 note_id、motely://note/<id>、或完整分享链接 ?note=<id>&ai_grant=<token>）
pub fn parse_note_ref(
    note_input: &str,
    explicit_grant: Option<&str>,
) -> (Option<String>, Option<String>) {
    let trimmed = note_input.trim();
    let mut parsed_grant = explicit_grant
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if trimmed.is_empty() {
        return (None, parsed_grant);
    }

    // 1. 提取查询串（同时兼容 URL ?... 与 hash 路由 #/...?...）
    let mut query_note: Option<String> = None;
    for candidate_q in [
        trimmed.split_once('?').map(|(_, q)| q.split('#').next().unwrap_or(q)),
        trimmed
            .split_once('#')
            .and_then(|(_, frag)| frag.split_once('?').map(|(_, q)| q)),
    ]
    .into_iter()
    .flatten()
    {
        if query_note.is_none() {
            query_note = extract_query_param(candidate_q, "note")
                .or_else(|| extract_query_param(candidate_q, "note_id"));
        }
        if parsed_grant.is_none() {
            parsed_grant = extract_query_param(candidate_q, "ai_grant")
                .or_else(|| extract_query_param(candidate_q, "grant"));
        }
    }

    if let Some(id) = query_note {
        return (Some(id), parsed_grant);
    }

    // 2. motely://note/<id> 或 https://host/notes/<id>
    let path_only = trimmed.split('?').next().unwrap_or(trimmed).split('#').next().unwrap_or(trimmed);
    if let Some(rest) = path_only.strip_prefix("motely://note/") {
        let id = rest.trim_matches('/').to_string();
        return ((!id.is_empty()).then_some(id), parsed_grant);
    }
    if let Some(idx) = path_only.find("/notes/") {
        let rest = &path_only[idx + "/notes/".len()..];
        let id = rest.split('/').next().unwrap_or("").trim().to_string();
        if !id.is_empty() {
            return (Some(id), parsed_grant);
        }
    }

    // 3. 若不是 URL 且不含空白，视作纯 note_id
    if !trimmed.contains("://") && !trimmed.contains('?') && !trimmed.contains('&') {
        return (Some(trimmed.to_string()), parsed_grant);
    }

    (None, parsed_grant)
}

fn normalize_tag_token(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if s.is_empty() {
        return None;
    }
    if s.chars()
        .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
    {
        Some(s.to_string())
    } else {
        None
    }
}

/// 确保 AI 创建/编辑后的正文带有 #AI 标签（不重复追加）
pub fn ensure_ai_tag(body_md: &str, extra_tags: &[String]) -> String {
    let existing = extract_tags(body_md);
    let mut existing_lower: std::collections::HashSet<String> =
        existing.iter().map(|t| t.to_ascii_lowercase()).collect();

    let mut to_append: Vec<String> = Vec::new();
    if !existing_lower.contains("ai") {
        to_append.push("#AI".to_string());
        existing_lower.insert("ai".to_string());
    }
    for raw in extra_tags {
        if let Some(clean) = normalize_tag_token(raw) {
            let low = clean.to_ascii_lowercase();
            if existing_lower.insert(low) {
                to_append.push(format!("#{clean}"));
            }
        }
    }

    if to_append.is_empty() {
        return body_md.to_string();
    }
    let tag_line = to_append.join(" ");
    let trimmed_end = body_md.trim_end();
    if trimmed_end.is_empty() {
        tag_line
    } else {
        format!("{trimmed_end}\n\n{tag_line}")
    }
}

fn is_pure_tag_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    !parts.is_empty()
        && parts.iter().all(|w| {
            w.starts_with('#')
                && w.len() > 1
                && w[1..]
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
        })
}

/// 追加内容到已有正文末尾，若文末原本有独立标签行（如 `#AI`），保持标签行仍在最底部
pub fn append_markdown_preserving_ai_tag(
    cur_body: &str,
    content_md: &str,
    heading: Option<&str>,
) -> String {
    let addition = match heading.map(str::trim).filter(|h| !h.is_empty()) {
        Some(h) => {
            let clean_h = h.trim_start_matches('#').trim();
            format!("## {clean_h}\n\n{}", content_md.trim())
        }
        None => content_md.trim().to_string(),
    };

    let trimmed_body = cur_body.trim_end();
    let (main_body, trailing_tags) = match trimmed_body.rsplit_once('\n') {
        Some((head, tail)) if is_pure_tag_line(tail) => (head.trim_end(), Some(tail.trim())),
        None if is_pure_tag_line(trimmed_body) => ("", Some(trimmed_body)),
        _ => (trimmed_body, None),
    };

    let mut combined = if main_body.is_empty() {
        addition
    } else if addition.is_empty() {
        main_body.to_string()
    } else {
        format!("{main_body}\n\n{addition}")
    };

    if let Some(tail) = trailing_tags {
        if !combined.is_empty() {
            combined.push_str("\n\n");
        }
        combined.push_str(tail);
    }

    ensure_ai_tag(&combined, &[])
}

// ============================================================================
// 远程 MCP Streamable HTTP (JSON-RPC 2.0) 处理器
// ============================================================================

fn apply_mcp_cors(headers: &mut HeaderMap) {
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type, Accept, Mcp-Session-Id"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("POST, OPTIONS"),
    );
}

fn mcp_json_response(status: StatusCode, body: Value) -> Response {
    let mut res = (status, Json(body)).into_response();
    apply_mcp_cors(res.headers_mut());
    res
}

fn rpc_ok(id: Value, result: Value) -> Response {
    mcp_json_response(
        StatusCode::OK,
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }),
    )
}

fn rpc_err(status: StatusCode, id: Value, code: i64, message: impl Into<String>) -> Response {
    mcp_json_response(
        status,
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": code,
                "message": message.into(),
            }
        }),
    )
}

fn tool_ok(payload: Value) -> Value {
    let pretty = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    json!({
        "content": [{ "type": "text", "text": pretty }],
        "structuredContent": payload,
        "isError": false
    })
}

fn tool_err(message: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": message.into() }],
        "isError": true
    })
}

pub async fn mcp_options() -> impl IntoResponse {
    let mut res = StatusCode::NO_CONTENT.into_response();
    apply_mcp_cors(res.headers_mut());
    res
}

pub async fn mcp_endpoint(
    State(st): State<AppState>,
    Query(q): Query<McpQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let raw_token = extract_bearer_token(&headers).or_else(|| {
        q.token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    });

    let Some(token) = raw_token else {
        return rpc_err(
            StatusCode::UNAUTHORIZED,
            Value::Null,
            -32001,
            "未提供 MCP Token（请设置 Authorization: Bearer <token> 或 ?token=<token>）",
        );
    };

    let (token_id, mcp_user_id, is_owner) = {
        let Ok(db) = st.core.db().lock() else {
            return rpc_err(StatusCode::INTERNAL_SERVER_ERROR, Value::Null, -32603, "数据库忙");
        };
        match verify_mcp_token_with_user(db.conn(), &token) {
            Ok(Some((tid, uid))) => {
                let owner_flag = get_user_by_id(db.conn(), &uid)
                    .ok()
                    .flatten()
                    .map(|u| u.role == "owner")
                    .unwrap_or_else(|| uid == OWNER_USER_ID);
                (tid, uid, owner_flag)
            }
            Ok(None) => {
                return rpc_err(
                    StatusCode::UNAUTHORIZED,
                    Value::Null,
                    -32001,
                    "MCP Token 无效或已被吊销",
                );
            }
            Err(e) => {
                return rpc_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Value::Null,
                    -32603,
                    e.to_string(),
                );
            }
        }
    };

    let rpc: RpcRequest = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(e) => {
            return rpc_err(
                StatusCode::BAD_REQUEST,
                Value::Null,
                -32700,
                format!("JSON-RPC 请求解析失败: {e}"),
            );
        }
    };

    // 无 id 的 notification（如 notifications/initialized）按 MCP Streamable HTTP 规范返回 202
    let Some(id) = rpc.id else {
        let mut res = StatusCode::ACCEPTED.into_response();
        apply_mcp_cors(res.headers_mut());
        return res;
    };

    let base_url = resolve_base_url(&st, &headers);
    let ip = client_ip(&headers);

    match rpc.method.as_str() {
        "initialize" => {
            let proto = rpc
                .params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("2025-03-26");
            rpc_ok(
                id,
                json!({
                    "protocolVersion": proto,
                    "capabilities": {
                        "tools": {
                            "listChanged": false
                        }
                    },
                    "serverInfo": {
                        "name": "motely-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "Motely 私人笔记最小权限 MCP 服务：1) 只能调用 create_note 创建新笔记，以及读取/编辑自己新建的笔记，或用户明确提供了单篇 AI 协作链接（?note=<id>&ai_grant=<token>）的笔记；2) 协作链接默认 24 小时后过期，且首次使用后自动锁定为当前客户端 Token；3) 禁止读取或搜索其他笔记，禁止删除笔记，禁止访问 E2EE 上锁笔记或保险库；4) 所有 AI 创建或编辑的笔记都会自动附带 #AI 标签。"
                }),
            )
        }
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => rpc_ok(id, json!({ "tools": mcp_tool_definitions() })),
        "tools/call" => {
            let Some(name) = rpc.params.get("name").and_then(|v| v.as_str()) else {
                return rpc_err(StatusCode::OK, id, -32602, "缺少 tools/call 参数 name");
            };
            let args = rpc
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let res = dispatch_tool_call(
                &st,
                &token_id,
                &mcp_user_id,
                is_owner,
                base_url.as_deref(),
                &ip,
                name,
                args,
            )
            .await;
            rpc_ok(id, res)
        }
        _ => rpc_err(
            StatusCode::OK,
            id,
            -32601,
            format!("不支持的方法: {}", rpc.method),
        ),
    }
}

fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "list_notebooks",
            "description": "获取可用的笔记本分类列表（如收件箱 inbox、工作 work、生活 life、阅读 read），供 create_note 选择目标笔记本。",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "create_note",
            "description": "新建一篇 Markdown 笔记。新建成功后会自动为该笔记打上 #AI 标签，并授予当前 AI 会话对该篇笔记的后续读取与任意编辑权限；返回笔记 ID 与访问链接。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "笔记标题" },
                    "body_md": { "type": "string", "description": "Markdown 格式的正文内容" },
                    "notebook_id": { "type": "string", "description": "目标笔记本 ID，默认 inbox" },
                    "tags": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "附加标签（无需带 #，服务端也会自动确保包含 #AI）"
                    }
                },
                "required": ["title", "body_md"],
                "additionalProperties": false
            }
        },
        {
            "name": "get_note",
            "description": "读取指定授权笔记的标题、Markdown 正文与当前版本号。仅允许读取当前 AI 新建的笔记，或用户分享了有效 AI 协作链接（?note=...&ai_grant=...）的单篇笔记；未授权笔记或 E2EE 上锁笔记会被拒绝。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note": { "type": "string", "description": "笔记 ID 或用户分享的 AI 协作链接" },
                    "ai_grant": { "type": "string", "description": "可选：单篇协作授权码（若 note 参数已是含 ai_grant 的完整链接可省略）" }
                },
                "required": ["note"],
                "additionalProperties": false
            }
        },
        {
            "name": "update_note",
            "description": "更新已授权笔记的标题、正文或所属笔记本（仅允许操作 AI 新建或持有协作链接的笔记；自动保留版本历史并自动确保包含 #AI 标签）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note": { "type": "string", "description": "笔记 ID 或用户分享的 AI 协作链接" },
                    "ai_grant": { "type": "string", "description": "可选：单篇协作授权码" },
                    "title": { "type": "string", "description": "新的笔记标题（省略则保持不变）" },
                    "body_md": { "type": "string", "description": "新的完整 Markdown 正文（省略则保持不变）" },
                    "notebook_id": { "type": "string", "description": "可选：移动到的笔记本 ID" },
                    "base_version": { "type": "integer", "description": "可选：期望版本号（用于并发冲突检测；省略则基于当前最新版本更新）" }
                },
                "required": ["note"],
                "additionalProperties": false
            }
        },
        {
            "name": "append_note",
            "description": "向已授权笔记的末尾追加补充 Markdown 内容（适合在原有内容后继续补充而不误删原文；自动保留版本历史并确保文末带有 #AI 标签）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note": { "type": "string", "description": "笔记 ID 或用户分享的 AI 协作链接" },
                    "ai_grant": { "type": "string", "description": "可选：单篇协作授权码" },
                    "heading": { "type": "string", "description": "可选：新增内容的小节标题（会自动格式化为 ## 小节标题）" },
                    "content_md": { "type": "string", "description": "要追加的 Markdown 正文内容" }
                },
                "required": ["note", "content_md"],
                "additionalProperties": false
            }
        }
    ])
}

fn note_to_mcp_payload(note: &Note, base_url: Option<&str>) -> Value {
    json!({
        "id": note.id,
        "title": note.title,
        "notebook_id": note.notebook_id,
        "body_md": note.body_md,
        "version": note.version,
        "tags": note.tags,
        "created_at": note.created_at,
        "updated_at": note.updated_at,
        "note_url": build_note_url(base_url, &note.id, None),
    })
}

fn verify_access_and_load_note(
    st: &AppState,
    token_id: &str,
    user_id: &str,
    is_owner: bool,
    note_raw: &str,
    explicit_grant: Option<&str>,
) -> Result<Note, Value> {
    let (maybe_id, grant_code) = parse_note_ref(note_raw, explicit_grant);
    let Some(note_id) = maybe_id else {
        return Err(tool_err("无法从参数 note 中解析出笔记 ID，请提供笔记 ID 或完整的 AI 协作链接"));
    };

    let allowed = {
        let Ok(db) = st.core.db().lock() else {
            return Err(tool_err("数据库忙，请稍后重试"));
        };
        match verify_note_access(db.conn(), token_id, &note_id, grant_code.as_deref()) {
            Ok(ok) => ok,
            Err(e) => return Err(tool_err(format!("校验笔记权限失败: {e}"))),
        }
    };

    if !allowed {
        return Err(tool_err(
            "无权访问该笔记：仅允许操作由当前 AI 新建的笔记，或用户在对应笔记内分享且未撤销的 AI 协作链接（且 E2EE 上锁笔记不可访问）",
        ));
    }

    let note = match st.core.get_note_for_user(user_id, is_owner, &note_id) {
        Ok(n) => n,
        Err(e) => return Err(tool_err(format!("读取笔记失败: {e}"))),
    };
    if note.is_locked {
        return Err(tool_err("已上锁的 E2EE 私密笔记禁止 AI 读取或编辑"));
    }
    Ok(note)
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_tool_call(
    st: &AppState,
    token_id: &str,
    user_id: &str,
    is_owner: bool,
    base_url: Option<&str>,
    ip: &str,
    name: &str,
    args: Value,
) -> Value {
    match name {
        "list_notebooks" => match st.core.list_notebooks_for_user(user_id) {
            Ok(list) => tool_ok(json!({ "notebooks": list })),
            Err(e) => tool_err(format!("获取笔记本列表失败: {e}")),
        },
        "create_note" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let raw_body = args
                .get("body_md")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let notebook_id = args
                .get("notebook_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let extra_tags: Vec<String> = args
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();

            if title.is_empty() && raw_body.trim().is_empty() {
                return tool_err("创建笔记失败：title 与 body_md 不能同时为空");
            }
            let body_with_tag = ensure_ai_tag(&raw_body, &extra_tags);
            let final_title = if title.is_empty() {
                "AI 笔记".to_string()
            } else {
                title
            };

            let created = match st.core.create_note_for_user(
                user_id,
                is_owner,
                CreateNoteInput {
                    title: final_title,
                    body_md: body_with_tag,
                    notebook_id,
                    pinned: false,
                    ..Default::default()
                },
            ) {
                Ok(n) => n,
                Err(e) => return tool_err(format!("创建笔记失败: {e}")),
            };

            {
                if let Ok(db) = st.core.db().lock() {
                    let _ = record_mcp_created_note(db.conn(), token_id, &created.id);
                    let _ = record_audit_for_user(
                        db.conn(),
                        Some(user_id),
                        &format!("MCP 创建笔记：{}", created.title),
                        None,
                        Some(ip),
                        true,
                    );
                }
            }

            tool_ok(note_to_mcp_payload(&created, base_url))
        }
        "get_note" => {
            let note_raw = args.get("note").and_then(|v| v.as_str()).unwrap_or("");
            let explicit_grant = args.get("ai_grant").and_then(|v| v.as_str());
            match verify_access_and_load_note(st, token_id, user_id, is_owner, note_raw, explicit_grant) {
                Ok(note) => tool_ok(note_to_mcp_payload(&note, base_url)),
                Err(err_val) => err_val,
            }
        }
        "update_note" => {
            let note_raw = args.get("note").and_then(|v| v.as_str()).unwrap_or("");
            let explicit_grant = args.get("ai_grant").and_then(|v| v.as_str());
            let cur = match verify_access_and_load_note(st, token_id, user_id, is_owner, note_raw, explicit_grant) {
                Ok(n) => n,
                Err(err_val) => return err_val,
            };

            let new_title = args
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string());
            let new_body = args
                .get("body_md")
                .and_then(|v| v.as_str())
                .map(|b| ensure_ai_tag(b, &[]))
                .unwrap_or_else(|| ensure_ai_tag(&cur.body_md, &[]));
            let new_nb = args
                .get("notebook_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let base_version = args
                .get("base_version")
                .and_then(|v| v.as_i64())
                .unwrap_or(cur.version);

            let updated = match st.core.update_note_for_user(
                user_id,
                is_owner,
                &cur.id,
                UpdateNoteInput {
                    notebook_id: new_nb,
                    group_id: None,
                    title: new_title,
                    body_md: Some(new_body),
                    enc_nonce: None,
                    pinned: None,
                    base_version,
                    ..Default::default()
                },
            ) {
                Ok(n) => n,
                Err(e) => return tool_err(format!("更新笔记失败: {e}")),
            };

            if let Ok(db) = st.core.db().lock() {
                let _ = record_audit_for_user(
                    db.conn(),
                    Some(user_id),
                    &format!("MCP 更新笔记：{}", updated.title),
                    None,
                    Some(ip),
                    true,
                );
            }

            tool_ok(note_to_mcp_payload(&updated, base_url))
        }
        "append_note" => {
            let note_raw = args.get("note").and_then(|v| v.as_str()).unwrap_or("");
            let explicit_grant = args.get("ai_grant").and_then(|v| v.as_str());
            let content_md = args
                .get("content_md")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if content_md.trim().is_empty() {
                return tool_err("追加内容失败：content_md 不能为空");
            }
            let heading = args.get("heading").and_then(|v| v.as_str());
            let cur = match verify_access_and_load_note(st, token_id, user_id, is_owner, note_raw, explicit_grant) {
                Ok(n) => n,
                Err(err_val) => return err_val,
            };

            let next_body = append_markdown_preserving_ai_tag(&cur.body_md, content_md, heading);
            let updated = match st.core.update_note_for_user(
                user_id,
                is_owner,
                &cur.id,
                UpdateNoteInput {
                    notebook_id: None,
                    group_id: None,
                    title: None,
                    body_md: Some(next_body),
                    enc_nonce: None,
                    pinned: None,
                    base_version: cur.version,
                    ..Default::default()
                },
            ) {
                Ok(n) => n,
                Err(e) => return tool_err(format!("追加笔记失败: {e}")),
            };

            if let Ok(db) = st.core.db().lock() {
                let _ = record_audit_for_user(
                    db.conn(),
                    Some(user_id),
                    &format!("MCP 追加笔记：{}", updated.title),
                    None,
                    Some(ip),
                    true,
                );
            }

            tool_ok(note_to_mcp_payload(&updated, base_url))
        }
        _ => tool_err(format!("未知或未开放的工具: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use motely_auth::mcp::{create_mcp_token, revoke_note_grant};
    use motely_auth::pairing::PairingManager;
    use motely_auth::ratelimit::LoginRateLimiter;
    use motely_auth::session::create_session;
    use motely_auth::setup::SetupTokenManager;
    use motely_core::model::LockNoteInput;
    use motely_core::MotelyCore;
    use tempfile::tempdir;

    fn make_state() -> (tempfile::TempDir, AppState, String) {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let session_tok = {
            let db = core.db().lock().unwrap();
            let (tok, _) = create_session(db.conn(), "TestMac", "desktop", 30).unwrap();
            tok
        };
        let state = AppState {
            core,
            setup_tokens: SetupTokenManager::new(),
            rate_limiter: LoginRateLimiter::new(),
            captcha: crate::captcha::CaptchaManager::new(),
            pairing: PairingManager::new(),
            pending_totp: Default::default(),
            public_domain: Some("notes.example.com".to_string()),
        };
        (dir, state, session_tok)
    }

    async fn call_mcp_raw(
        st: AppState,
        token: Option<&str>,
        rpc_body: Value,
    ) -> (StatusCode, Value) {
        let mut headers = HeaderMap::new();
        if let Some(t) = token {
            headers.insert(
                header::AUTHORIZATION,
                HeaderValue::from_str(&format!("Bearer {t}")).unwrap(),
            );
        }
        let bytes = Bytes::from(serde_json::to_vec(&rpc_body).unwrap());
        let resp = mcp_endpoint(State(st), Query(McpQuery { token: None }), headers, bytes).await;
        let status = resp.status();
        let body_bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let val: Value = serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);
        (status, val)
    }

    #[test]
    fn parse_note_ref_and_ai_tag_helpers_work() {
        let (id1, g1) = parse_note_ref("https://notes.example.com/?note=n-123&ai_grant=mtly_ng_abc", None);
        assert_eq!(id1.as_deref(), Some("n-123"));
        assert_eq!(g1.as_deref(), Some("mtly_ng_abc"));

        let (id2, g2) = parse_note_ref("motely://note/n-456?ai_grant=mtly_ng_xyz", None);
        assert_eq!(id2.as_deref(), Some("n-456"));
        assert_eq!(g2.as_deref(), Some("mtly_ng_xyz"));

        let (id3, g3) = parse_note_ref("plain-id-789", Some("mtly_ng_exp"));
        assert_eq!(id3.as_deref(), Some("plain-id-789"));
        assert_eq!(g3.as_deref(), Some("mtly_ng_exp"));

        let tagged = ensure_ai_tag("第一段内容", &["工作".to_string(), "AI".to_string()]);
        assert_eq!(tagged, "第一段内容\n\n#AI #工作");
        // 已有 #ai 不重复追加
        assert_eq!(ensure_ai_tag("已有 #ai 标签", &[]), "已有 #ai 标签");

        // append_markdown_preserving_ai_tag 保留末尾 #AI 行在文末
        let appended = append_markdown_preserving_ai_tag("原始段落\n\n#AI", "补充内容", Some("AI 补充"));
        assert_eq!(appended, "原始段落\n\n## AI 补充\n\n补充内容\n\n#AI");
    }

    #[tokio::test]
    async fn mcp_end_to_end_isolation_and_collaboration_flow() {
        let (_dir, st, _sess) = make_state();

        // 1. 预先存在两篇私人笔记与一篇上锁笔记
        let private_a = st
            .core
            .create_note(CreateNoteInput {
                title: "私人账本".into(),
                body_md: "不可被 AI 未授权读取".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        let private_b = st
            .core
            .create_note(CreateNoteInput {
                title: "私人日记".into(),
                body_md: "绝对隔离".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        let locked_note = st
            .core
            .create_note(CreateNoteInput {
                title: "加密笔记".into(),
                body_md: "cipher".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        st.core
            .lock_note(
                &locked_note.id,
                LockNoteInput {
                title_hint: None,
                    title_placeholder: None,
                    ciphertext: "deadbeef01020304".into(),
                    enc_nonce: "00112233445566778899aabb".into(),
                    base_version: locked_note.version,
                },
            )
            .unwrap();

        // 2. 创建 MCP Token
        let mcp_plain = {
            let db = st.core.db().lock().unwrap();
            let (_info, plain) = create_mcp_token(db.conn(), "Test Agent").unwrap();
            plain
        };

        // 3. 未传 token 返回 401
        let (st_unauth, _) = call_mcp_raw(st.clone(), None, json!({"jsonrpc":"2.0","id":1,"method":"ping"})).await;
        assert_eq!(st_unauth, StatusCode::UNAUTHORIZED);

        // 4. tools/list 严格只包含 5 个允许工具，不含搜索/枚举/删除
        let (st_list, res_list) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        )
        .await;
        assert_eq!(st_list, StatusCode::OK);
        let tool_names: Vec<&str> = res_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            tool_names,
            vec!["list_notebooks", "create_note", "get_note", "update_note", "append_note"]
        );

        // 5. create_note 自动打 #AI 标签，且当前 MCP 可自由编辑自己新建的笔记
        let (_, res_create) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "create_note",
                    "arguments": {
                        "title": "AI 生成周报",
                        "body_md": "本周完成 3 项工作",
                        "notebook_id": "work"
                    }
                }
            }),
        )
        .await;
        assert_eq!(res_create["result"]["isError"], false);
        let created_id = res_create["result"]["structuredContent"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(res_create["result"]["structuredContent"]["body_md"]
            .as_str()
            .unwrap()
            .contains("#AI"));

        // 对自己新建的笔记追加内容
        let (_, res_append_own) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "append_note",
                    "arguments": {
                        "note": created_id,
                        "heading": "下周计划",
                        "content_md": "1. 继续推进"
                    }
                }
            }),
        )
        .await;
        assert_eq!(res_append_own["result"]["isError"], false);
        assert_eq!(
            res_append_own["result"]["structuredContent"]["body_md"],
            "本周完成 3 项工作\n\n## 下周计划\n\n1. 继续推进\n\n#AI"
        );

        // 6. 尝试读取或编辑未授权旧笔记 private_a -> 被拒绝
        let (_, res_deny) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "get_note",
                    "arguments": { "note": private_a.id }
                }
            }),
        )
        .await;
        assert_eq!(res_deny["result"]["isError"], true);

        // 7. 为 private_a 签发协作链接后，可凭链接读取并补充，且自动打上 #AI 标签（并验证 TOFU 锁定）
        let (grant_id, collab_url) = {
            let db = st.core.db().lock().unwrap();
            let (g, plain_g) = create_note_ai_grant(db.conn(), &private_a.id, None).unwrap();
            (
                g.id,
                format!("https://notes.example.com/?note={}&ai_grant={plain_g}", private_a.id),
            )
        };
        let second_mcp_plain = {
            let db = st.core.db().lock().unwrap();
            let (_info, plain) = create_mcp_token(db.conn(), "Other Agent").unwrap();
            plain
        };
        let (_, res_collab_read) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "get_note",
                    "arguments": { "note": collab_url }
                }
            }),
        )
        .await;
        assert_eq!(res_collab_read["result"]["isError"], false);
        assert_eq!(res_collab_read["result"]["structuredContent"]["title"], "私人账本");

        // 另一个 MCP Token 拿着泄露出去的同一协作链接访问 -> 因首次已被绑定到 mcp_plain 而被拒
        let (_, res_hijack) = call_mcp_raw(
            st.clone(),
            Some(&second_mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 61,
                "method": "tools/call",
                "params": {
                    "name": "get_note",
                    "arguments": { "note": collab_url }
                }
            }),
        )
        .await;
        assert_eq!(res_hijack["result"]["isError"], true);

        // 拿着 private_a 的协作链接去读 private_b -> 被拒（把 note 换成 private_b 但带上同一 grant）
        let grant_only = collab_url.split("ai_grant=").nth(1).unwrap();
        let (_, res_cross) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {
                    "name": "get_note",
                    "arguments": { "note": private_b.id, "ai_grant": grant_only }
                }
            }),
        )
        .await;
        assert_eq!(res_cross["result"]["isError"], true);

        // 补充 private_a 并检查自动打上 #AI 标签
        let (_, res_collab_append) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {
                    "name": "append_note",
                    "arguments": { "note": collab_url, "content_md": "AI 补充预算明细" }
                }
            }),
        )
        .await;
        assert_eq!(res_collab_append["result"]["isError"], false);
        let tags: Vec<&str> = res_collab_append["result"]["structuredContent"]["tags"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(tags.iter().any(|t| t.eq_ignore_ascii_case("AI")));

        // 8. 撤销授权后，原协作链接立即失效
        {
            let db = st.core.db().lock().unwrap();
            assert!(revoke_note_grant(db.conn(), &grant_id).unwrap());
        }
        let (_, res_after_revoke) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {
                    "name": "get_note",
                    "arguments": { "note": collab_url }
                }
            }),
        )
        .await;
        assert_eq!(res_after_revoke["result"]["isError"], true);

        // 9. 上锁笔记也不可通过 MCP 读取
        let (_, res_locked) = call_mcp_raw(
            st.clone(),
            Some(&mcp_plain),
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "get_note",
                    "arguments": { "note": locked_note.id }
                }
            }),
        )
        .await;
        assert_eq!(res_locked["result"]["isError"], true);
    }

    #[tokio::test]
    async fn add_mcp_token_requires_recent_step_up() {
        let (_dir, st, sess_tok) = make_state();
        let headers = HeaderMap::new();

        let expired_session = AuthedSession {
            token: sess_tok.clone(),
            device_id: "dev-1".into(),
            last_step_up_at: chrono::Utc::now().timestamp_millis() - (STEP_UP_WINDOW_SECS + 60) * 1000,
            user_id: "owner".into(),
            role: "owner".into(),
        };
        let resp_blocked = add_mcp_token(
            State(st.clone()),
            Extension(expired_session),
            headers.clone(),
            Json(CreateMcpTokenReq {
                name: "Hijack Agent".into(),
            }),
        )
        .await
        .unwrap_or_else(|e| panic!("unexpected ApiError: {}", e.0));
        assert_eq!(resp_blocked.status(), StatusCode::FORBIDDEN);
        let body = axum::body::to_bytes(resp_blocked.into_body(), 64 * 1024)
            .await
            .unwrap();
        let val: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(val["code"], "STEP_UP_REQUIRED");

        let fresh_session = AuthedSession {
            token: sess_tok,
            device_id: "dev-1".into(),
            last_step_up_at: chrono::Utc::now().timestamp_millis(),
            user_id: "owner".into(),
            role: "owner".into(),
        };
        let resp_ok = add_mcp_token(
            State(st),
            Extension(fresh_session),
            headers,
            Json(CreateMcpTokenReq {
                name: "Trusted Agent".into(),
            }),
        )
        .await
        .unwrap_or_else(|e| panic!("unexpected ApiError: {}", e.0));
        assert_eq!(resp_ok.status(), StatusCode::CREATED);
    }
}
