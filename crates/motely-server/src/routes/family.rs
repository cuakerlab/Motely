use axum::extract::{Extension, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

use motely_auth::audit::record_audit_for_user;
use motely_auth::family::{
    accept_family_invite, create_family_invite, get_family_config, get_user_by_id,
    list_family_invites, list_users, lookup_valid_invite, revoke_family_invite, set_user_status,
    update_family_config, update_user_passphrase, update_user_profile, PublicUserInfo,
    OWNER_USER_ID,
};
use motely_auth::passphrase::hash_passphrase;
use motely_auth::session::{create_session_for_user, is_step_up_valid};
use motely_auth::AuthError;
use motely_core::model::CoreError;

use crate::middleware::{build_session_cookie, AuthedSession};
use crate::routes::auth::{
    client_ip, infer_device_kind, infer_device_name, is_native_client, rate_keys, step_up_required,
    with_cookie, SESSION_TTL_DAYS, STEP_UP_WINDOW_SECS,
};
use crate::routes::mcp::resolve_base_url;
use crate::routes::{ApiError, AppState};

fn map_auth_err(err: AuthError) -> ApiError {
    match err {
        AuthError::InvalidInput(msg) => ApiError(CoreError::InvalidInput(msg)),
        AuthError::Db(e) => ApiError(CoreError::Db(e)),
        other => ApiError(CoreError::Crypto(other.to_string())),
    }
}

fn require_owner(session: &AuthedSession) -> Result<(), ApiError> {
    if !session.is_owner() {
        return Err(ApiError(CoreError::Forbidden(
            "仅空间管理员（Owner）可执行此操作".into(),
        )));
    }
    Ok(())
}

// ============================================================================
// 公开家庭邀请校验与受邀加入接口
// ============================================================================

pub async fn get_public_invite(
    State(st): State<AppState>,
    Path(code): Path<String>,
) -> Result<Response, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let cfg = get_family_config(db.conn()).map_err(map_auth_err)?;
    if !cfg.enabled {
        return Ok((
            StatusCode::NOT_FOUND,
            Json(json!({ "valid": false, "error": "当前实例未开启协作空间模式" })),
        )
            .into_response());
    }
    let Some(invite) = lookup_valid_invite(db.conn(), &code).map_err(map_auth_err)? else {
        return Ok((
            StatusCode::GONE,
            Json(json!({ "valid": false, "error": "邀请链接无效、已被使用或已过期" })),
        )
            .into_response());
    };
    Ok(Json(json!({
        "valid": true,
        "family_name": cfg.family_name,
        "display_hint": invite.display_hint,
        "expires_at": invite.expires_at,
    }))
    .into_response())
}

#[derive(Debug, Deserialize)]
pub struct JoinFamilyReq {
    pub code: String,
    pub username: String,
    pub display_name: String,
    pub avatar_color: Option<String>,
    pub passphrase: String,
    pub device_name: Option<String>,
}

pub async fn join_family(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<JoinFamilyReq>,
) -> Result<Response, ApiError> {
    let ip = client_ip(&headers);
    let keys = rate_keys(&ip, Some(req.username.as_str()));
    let key_refs: Vec<&str> = keys.iter().map(String::as_str).collect();
    if let Some(wait_secs) = st.rate_limiter.check_locked_any(key_refs.iter().copied()) {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": format!("操作过于频繁，请 {wait_secs} 秒后再试") })),
        )
            .into_response());
    }
    if st.rate_limiter.global_exceeded() {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "操作过于频繁，请稍后再试" })),
        )
            .into_response());
    }

    let pass_len = req.passphrase.chars().count();
    if pass_len < 8 || pass_len > 256 {
        return Err(CoreError::InvalidInput("访问口令长度需在 8~256 个字符之间".into()).into());
    }

    let dev_name = infer_device_name(&headers, req.device_name);
    let dev_kind = infer_device_kind(&headers, "web");
    let native = is_native_client(&headers);
    let pass_hash = hash_passphrase(&req.passphrase)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;

    let (user, token, device_id) = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let cfg = get_family_config(db.conn()).map_err(map_auth_err)?;
        if !cfg.enabled {
            return Err(CoreError::Forbidden("当前实例未开启协作空间模式".into()).into());
        }
        let user = match accept_family_invite(
            db.conn(),
            &req.code,
            &req.username,
            &req.display_name,
            req.avatar_color.as_deref(),
            &pass_hash,
        ) {
            Ok(u) => u,
            Err(e) => {
                st.rate_limiter.record_failure_many(key_refs.iter().copied());
                let _ = record_audit_for_user(
                    db.conn(),
                    None,
                    &format!("受邀加入失败: {}", e),
                    None,
                    Some(&ip),
                    false,
                );
                return Err(map_auth_err(e));
            }
        };
        st.rate_limiter.record_success_many(key_refs.iter().copied());

        let (tok, dev_id) =
            create_session_for_user(db.conn(), &user.id, &dev_name, dev_kind, SESSION_TTL_DAYS)
                .map_err(map_auth_err)?;
        let _ = record_audit_for_user(
            db.conn(),
            Some(&user.id),
            &format!("协作成员加入: {} (@{})", user.display_name, user.username),
            Some(&dev_id),
            Some(&ip),
            true,
        );
        (user, tok, dev_id)
    };

    let cookie = build_session_cookie(&token, &headers, SESSION_TTL_DAYS * 86_400);
    let mut body = json!({
        "ok": true,
        "user": user,
        "device_id": device_id,
    });
    if native {
        body["session_token"] = json!(token);
    }
    Ok(with_cookie(StatusCode::CREATED, cookie, body))
}

// ============================================================================
// 受保护家庭空间与成员管理接口
// ============================================================================

pub async fn get_family_overview(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let config = get_family_config(db.conn()).map_err(map_auth_err)?;
    let me = get_user_by_id(db.conn(), &session.user_id)
        .map_err(map_auth_err)?
        .map(|u| PublicUserInfo::from(&u));
    let members = list_users(db.conn()).map_err(map_auth_err)?;
    let invites = if session.is_owner() {
        list_family_invites(db.conn()).map_err(map_auth_err)?
    } else {
        Vec::new()
    };
    Ok(Json(json!({
        "config": config,
        "me": me,
        "members": members,
        "invites": invites,
    })))
}

#[derive(Debug, Deserialize)]
pub struct UpdateMyProfileReq {
    pub display_name: Option<String>,
    pub avatar_color: Option<String>,
}

pub async fn update_my_profile(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Json(req): Json<UpdateMyProfileReq>,
) -> Result<impl IntoResponse, ApiError> {
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let updated = update_user_profile(
        db.conn(),
        &session.user_id,
        req.display_name.as_deref(),
        req.avatar_color.as_deref(),
    )
    .map_err(map_auth_err)?;
    Ok(Json(updated))
}

#[derive(Debug, Deserialize)]
pub struct UpdateFamilyConfigReq {
    pub enabled: Option<bool>,
    pub family_name: Option<String>,
}

pub async fn patch_family_config(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<UpdateFamilyConfigReq>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let cfg = update_family_config(db.conn(), req.enabled, req.family_name.as_deref())
        .map_err(map_auth_err)?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!(
            "更新协作空间配置（{}，{}）",
            if cfg.enabled { "已开启" } else { "已关闭" },
            cfg.family_name
        ),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(cfg))
}

pub async fn get_family_invites(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let invites = list_family_invites(db.conn()).map_err(map_auth_err)?;
    Ok(Json(invites))
}

#[derive(Debug, Deserialize, Default)]
pub struct CreateInviteReq {
    #[serde(default)]
    pub display_hint: String,
    pub ttl_hours: Option<i64>,
}

pub async fn post_family_invite(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<CreateInviteReq>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let ip = client_ip(&headers);
    let ttl_hours = req.ttl_hours.unwrap_or(72);

    let (invite, code) = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let cfg = get_family_config(db.conn()).map_err(map_auth_err)?;
        if !cfg.enabled {
            return Err(CoreError::InvalidInput("请先开启协作空间后再生成邀请".into()).into());
        }
        let res = create_family_invite(db.conn(), &session.user_id, &req.display_hint, ttl_hours)
            .map_err(map_auth_err)?;
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!(
                "创建协作成员邀请（备注: {}）",
                if res.0.display_hint.is_empty() {
                    "无"
                } else {
                    &res.0.display_hint
                }
            ),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
        res
    };

    let join_url = match resolve_base_url(&st, &headers) {
        Some(base) => format!("{base}/join/{code}"),
        None => format!("/join/{code}"),
    };
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "invite": invite,
            "code": code,
            "join_url": join_url,
        })),
    ))
}

pub async fn delete_family_invite(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let revoked = revoke_family_invite(db.conn(), &id).map_err(map_auth_err)?;
    if !revoked {
        return Err(CoreError::NotFound("邀请记录不存在".into()).into());
    }
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("撤销协作空间邀请: {id}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct UpdateMemberStatusReq {
    pub status: String,
}

pub async fn patch_family_member(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpdateMemberStatusReq>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    if crate::demo::enabled() && req.status == "disabled" {
        return Err(CoreError::Forbidden(
            "公开演示实例不允许停用或删除账号。数据会在 UTC 午夜自动恢复。".into(),
        )
        .into());
    }
    if id == OWNER_USER_ID || id == session.user_id {
        return Err(CoreError::InvalidInput("不能停用空间管理员账号本身".into()).into());
    }
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let updated = set_user_status(db.conn(), &id, &req.status).map_err(map_auth_err)?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!(
            "变更协作成员状态: @{} -> {}",
            updated.username, updated.status
        ),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(updated))
}

#[derive(Debug, Deserialize)]
pub struct ResetMemberPassphraseReq {
    pub new_passphrase: String,
}

pub async fn reset_member_passphrase(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ResetMemberPassphraseReq>,
) -> Result<Response, ApiError> {
    require_owner(&session)?;
    crate::demo::reject_demo("重置成员口令")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    if id == OWNER_USER_ID || id == session.user_id {
        return Err(
            CoreError::InvalidInput("管理员请使用个人安全设置修改自己的口令".into()).into(),
        );
    }
    let len = req.new_passphrase.chars().count();
    if len < 8 || len > 256 {
        return Err(CoreError::InvalidInput("访问口令长度需在 8~256 个字符之间".into()).into());
    }
    let new_hash = hash_passphrase(&req.new_passphrase)
        .map_err(|e| CoreError::Crypto(e.to_string()))?;
    let ip = client_ip(&headers);

    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let Some(target) = get_user_by_id(db.conn(), &id).map_err(map_auth_err)? else {
        return Err(CoreError::NotFound("成员不存在".into()).into());
    };
    update_user_passphrase(db.conn(), &id, &new_hash).map_err(map_auth_err)?;
    db.conn()
        .execute("DELETE FROM sessions WHERE user_id = ?1", params![&id])?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("管理员重设成员口令并下线全部设备: @{}", target.username),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::router::build_router;
    use axum::body::Body;
    use axum::http::{header, Request};
    use motely_auth::setup::SetupTokenManager;
    use motely_core::MotelyCore;
    use serde_json::Value;
    use tower::Service;

    async fn call_app(
        app: &mut axum::Router,
        method: &str,
        uri: &str,
        cookie: Option<&str>,
        json_body: Option<Value>,
    ) -> (StatusCode, HeaderMap, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(c) = cookie {
            builder = builder.header(header::COOKIE, c);
        }
        let body = match json_body {
            Some(v) => {
                builder = builder.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let req = builder.body(body).unwrap();
        std::future::poll_fn(|cx| {
            <axum::Router as Service<Request<Body>>>::poll_ready(app, cx)
        })
        .await
        .unwrap();
        let res = <axum::Router as Service<Request<Body>>>::call(app, req)
            .await
            .unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap()
            .to_vec();
        (status, headers, bytes)
    }

    async fn call_json(
        app: &mut axum::Router,
        method: &str,
        uri: &str,
        cookie: Option<&str>,
        json_body: Option<Value>,
    ) -> (StatusCode, HeaderMap, Value) {
        let (st, hdrs, bytes) = call_app(app, method, uri, cookie, json_body).await;
        let val = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (st, hdrs, val)
    }

    fn extract_cookie(hdrs: &HeaderMap) -> String {
        hdrs.get(header::SET_COOKIE)
            .expect("missing Set-Cookie")
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    }

    async fn upload_multipart(
        app: &mut axum::Router,
        uri: &str,
        cookie: &str,
        file_name: &str,
        payload: &[u8],
        extra_fields: &[(&str, &str)],
    ) -> (StatusCode, Value) {
        let boundary = "----MotelyFamilyTestBoundary123";
        let mut body = Vec::new();
        for (k, v) in extra_fields {
            body.extend_from_slice(
                format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n"
                )
                .as_bytes(),
            );
        }
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(payload);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::COOKIE, cookie)
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(Body::from(body))
            .unwrap();
        std::future::poll_fn(|cx| {
            <axum::Router as Service<Request<Body>>>::poll_ready(app, cx)
        })
        .await
        .unwrap();
        let res = <axum::Router as Service<Request<Body>>>::call(app, req)
            .await
            .unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap();
        let val = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, val)
    }

    #[tokio::test]
    async fn family_edition_solo_compat_isolation_collaboration_and_revocation_e2e() {
        let tmp = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(tmp.path(), None).unwrap();
        let setup = SetupTokenManager::new();
        let setup_token = setup.current_or_create();
        let mut app = build_router(core, None, setup, Some("notes.example.com".into()));

        // 1. 个人版默认模式（family_enabled == false），无 username 登录完全向后兼容
        let (st, _, status_pre) = call_json(&mut app, "GET", "/api/auth/status", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(status_pre["family_enabled"], false);

        let (st, _, _) = call_json(
            &mut app,
            "POST",
            "/api/setup/finish",
            None,
            Some(json!({ "token": setup_token, "passphrase": "owner-secret-pass-1" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let owner_cap = crate::routes::auth::tests::solve_captcha_for_test(&mut app).await;
        let (st, owner_hdrs, owner_login) = call_json(
            &mut app,
            "POST",
            "/api/auth/passphrase",
            None,
            Some(json!({ "passphrase": "owner-secret-pass-1", "captcha_token": owner_cap })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(owner_login["user"]["id"], "owner");
        let owner_cookie = extract_cookie(&owner_hdrs);

        let (st, _, auth_ok) =
            call_json(&mut app, "GET", "/api/auth/status", Some(&owner_cookie), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(auth_ok["authenticated"], true);
        assert_eq!(auth_ok["family_enabled"], false);
        assert_eq!(auth_ok["has_multiple_users"], false);

        // 2. 开启家庭模式 -> 生成邀请 -> alice 受邀加入 -> 邀请不可复用 -> 更新个人资料
        let (st, _, cfg_res) = call_json(
            &mut app,
            "PATCH",
            "/api/family/config",
            Some(&owner_cookie),
            Some(json!({ "enabled": true, "family_name": "星光之家" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cfg_res["enabled"], true);
        assert_eq!(cfg_res["family_name"], "星光之家");

        let (st, _, inv_res) = call_json(
            &mut app,
            "POST",
            "/api/family/invites",
            Some(&owner_cookie),
            Some(json!({ "display_hint": "给 Alice", "ttl_hours": 24 })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let invite_code = inv_res["code"].as_str().unwrap().to_string();

        let (st, _, inv_pub) = call_json(
            &mut app,
            "GET",
            &format!("/api/family/invites/{invite_code}"),
            None,
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inv_pub["valid"], true);
        assert_eq!(inv_pub["family_name"], "星光之家");

        let (st, alice_hdrs, join_res) = call_json(
            &mut app,
            "POST",
            "/api/family/join",
            None,
            Some(json!({
                "code": invite_code,
                "username": "alice",
                "display_name": "Alice",
                "avatar_color": "#2f6bff",
                "passphrase": "alice-secret-pass-1"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let alice_id = join_res["user"]["id"].as_str().unwrap().to_string();
        assert_eq!(join_res["user"]["role"], "member");
        let alice_cookie = extract_cookie(&alice_hdrs);

        // 重复使用同一邀请码必须被拒
        let (st, _, _) = call_json(
            &mut app,
            "POST",
            "/api/family/join",
            None,
            Some(json!({
                "code": invite_code,
                "username": "bob",
                "display_name": "Bob",
                "passphrase": "bob-secret-pass-1"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 成员修改自己的显示名称与头像色
        let (st, _, prof_res) = call_json(
            &mut app,
            "PATCH",
            "/api/me/profile",
            Some(&alice_cookie),
            Some(json!({ "display_name": "小爱", "avatar_color": "#0d9488" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(prof_res["display_name"], "小爱");

        // 3. 严格隐私隔离验证
        // 3.1 owner 和 alice 各自创建私密笔记与各自私密附件、私密中转文件、保险库条目
        let (st, owner_att) = upload_multipart(
            &mut app,
            "/api/attachments",
            &owner_cookie,
            "owner-doc.txt",
            b"owner-secret-attachment-bytes",
            &[],
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let owner_sha = owner_att["sha256"].as_str().unwrap().to_string();

        let (st, _, owner_priv_note) = call_json(
            &mut app,
            "POST",
            "/api/notes",
            Some(&owner_cookie),
            Some(json!({
                "title": "Owner私密日记",
                "body_md": format!("仅Owner可见秘密关键词_OMEGA\n[附件](attachment://{owner_sha})"),
                "visibility": "private"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let owner_priv_id = owner_priv_note["id"].as_str().unwrap().to_string();

        let (st, _, alice_priv_note) = call_json(
            &mut app,
            "POST",
            "/api/notes",
            Some(&alice_cookie),
            Some(json!({
                "title": "Alice私密日记",
                "body_md": "仅Alice可见秘密关键词_ALICE",
                "visibility": "private"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let alice_priv_id = alice_priv_note["id"].as_str().unwrap().to_string();

        // 双向私密笔记互不可见
        let (st, _, _) = call_json(
            &mut app,
            "GET",
            &format!("/api/notes/{owner_priv_id}"),
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);
        let (st, _, _) = call_json(
            &mut app,
            "GET",
            &format!("/api/notes/{alice_priv_id}"),
            Some(&owner_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        // 私密附件 /a/:sha256 对非上传者返回 404
        let (st, _, _) = call_app(
            &mut app,
            "GET",
            &format!("/a/{owner_sha}"),
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        // 私密中转文件互不可见
        let (st, owner_drop) = upload_multipart(
            &mut app,
            "/api/drop",
            &owner_cookie,
            "owner-private.bin",
            b"drop-owner-only-1234",
            &[("visibility", "private")],
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let owner_drop_id = owner_drop["id"].as_str().unwrap().to_string();

        let (st, _, alice_drop_list) =
            call_json(&mut app, "GET", "/api/drop", Some(&alice_cookie), None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(alice_drop_list["items"].as_array().unwrap().is_empty());
        let (st, _, _) = call_app(
            &mut app,
            "GET",
            &format!("/api/drop/{owner_drop_id}/download"),
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        // 保险库严格隔离
        let (st, _, _) = call_json(
            &mut app,
            "POST",
            "/api/vault/items",
            Some(&owner_cookie),
            Some(json!({
                "id": "v-owner-1",
                "ciphertext_hex": hex::encode(b"cipher-owner"),
                "nonce_hex": "11".repeat(12)
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _, alice_vault) =
            call_json(&mut app, "GET", "/api/vault/items", Some(&alice_cookie), None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(alice_vault.as_array().unwrap().is_empty());

        // sync/pull、search 均隔离
        let (st, _, alice_sync) =
            call_json(&mut app, "GET", "/api/sync/pull", Some(&alice_cookie), None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(alice_sync["vault_items"].as_array().unwrap().is_empty());
        assert_eq!(alice_sync["notes"].as_array().unwrap().len(), 1);
        assert_eq!(alice_sync["notes"][0]["id"], alice_priv_id);

        let (st, _, alice_search) = call_json(
            &mut app,
            "GET",
            "/api/search?q=%E5%AF%86%E9%92%A5_OMEGA",
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(alice_search.as_array().unwrap().is_empty());

        // 管理员专属接口 alice 返回 403
        for (method, path, body) in [
            ("GET", "/api/backups", None),
            ("PATCH", "/api/family/config", Some(json!({ "enabled": false }))),
            ("GET", "/api/family/invites", None),
        ] {
            let (st, _, _) = call_json(&mut app, method, path, Some(&alice_cookie), body).await;
            assert_eq!(st, StatusCode::FORBIDDEN, "{method} {path} should return 403");
        }

        // export_zip 只导出各自拥有的笔记
        let (st, _, _) = call_json(
            &mut app,
            "POST",
            "/api/auth/step-up",
            Some(&alice_cookie),
            Some(json!({ "passphrase": "alice-secret-pass-1" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _, zip_bytes) =
            call_app(&mut app, "GET", "/api/export", Some(&alice_cookie), None).await;
        assert_eq!(st, StatusCode::OK);
        let zip_str = String::from_utf8_lossy(&zip_bytes);
        assert!(zip_str.contains("Alice私密日记") || zip_bytes.starts_with(b"PK"));
        assert!(!zip_str.contains("Owner私密日记"));

        // 4. 家庭协作验证：family_read / family_edit / E2EE 禁共享 / secret:// 脱敏防写回
        let (st, _, fam_read) = call_json(
            &mut app,
            "POST",
            "/api/notes",
            Some(&owner_cookie),
            Some(json!({
                "title": "家庭公告",
                "body_md": "每周五打扫卫生",
                "visibility": "family_read"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let fam_read_id = fam_read["id"].as_str().unwrap().to_string();

        let (st, _, alice_read) = call_json(
            &mut app,
            "GET",
            &format!("/api/notes/{fam_read_id}"),
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(alice_read["can_edit"], false);

        let (st, _, _) = call_json(
            &mut app,
            "PATCH",
            &format!("/api/notes/{fam_read_id}"),
            Some(&alice_cookie),
            Some(json!({ "title": "越权修改", "base_version": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // family_edit 协作读写，记录 last_editor_name 与修订；非作者删返回 403，owner 可删
        let (st, _, fam_edit) = call_json(
            &mut app,
            "POST",
            "/api/notes",
            Some(&owner_cookie),
            Some(json!({
                "notebook_id": "family",
                "title": "周末采购清单",
                "body_md": "- 牛奶\n- 鸡蛋"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(fam_edit["visibility"], "family_edit");
        let fam_edit_id = fam_edit["id"].as_str().unwrap().to_string();

        let (st, _, edited) = call_json(
            &mut app,
            "PATCH",
            &format!("/api/notes/{fam_edit_id}"),
            Some(&alice_cookie),
            Some(json!({
                "body_md": "- 牛奶\n- 鸡蛋\n- 草莓",
                "base_version": 1
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(edited["version"], 2);
        assert_eq!(edited["last_editor_name"], "小爱");

        let (st, _, revs) = call_json(
            &mut app,
            "GET",
            &format!("/api/notes/{fam_edit_id}/revisions"),
            Some(&owner_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(revs.as_array().unwrap().len(), 1);
        assert_eq!(revs[0]["editor_name"], "小爱");

        let (st, _, _) = call_json(
            &mut app,
            "DELETE",
            &format!("/api/notes/{fam_edit_id}"),
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // 已上锁 E2EE 笔记设为家庭共享返回 400
        let (st, _, _) = call_json(
            &mut app,
            "POST",
            &format!("/api/notes/{owner_priv_id}/lock"),
            Some(&owner_cookie),
            Some(json!({
                "title_placeholder": "🔒 锁定",
                "ciphertext": "deadbeef",
                "enc_nonce": "aa".repeat(12),
                "base_version": 1
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _, _) = call_json(
            &mut app,
            "PATCH",
            &format!("/api/notes/{owner_priv_id}"),
            Some(&owner_cookie),
            Some(json!({ "visibility": "family_edit", "base_version": 2 })),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 含 secret:// 的家庭协作笔记对非作者正文和搜索摘要脱敏且禁止非作者编辑 (403)
        let (st, _, secret_note) = call_json(
            &mut app,
            "POST",
            "/api/notes",
            Some(&owner_cookie),
            Some(json!({
                "title": "家庭共享WiFi",
                "body_md": "客厅路由器账号密码见 [WiFi密码](secret://vault-123) 关键词WIFI_HINT",
                "visibility": "family_edit"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let secret_note_id = secret_note["id"].as_str().unwrap().to_string();

        let (st, _, alice_secret_view) = call_json(
            &mut app,
            "GET",
            &format!("/api/notes/{secret_note_id}"),
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(!alice_secret_view["body_md"].as_str().unwrap().contains("secret://"));
        assert!(alice_secret_view["body_md"].as_str().unwrap().contains("[作者私密引用]"));
        assert_eq!(alice_secret_view["can_edit"], false);

        let (st, _, search_secret) = call_json(
            &mut app,
            "GET",
            "/api/search?q=WIFI_HINT",
            Some(&alice_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(search_secret.as_array().unwrap().len(), 1);
        assert!(!search_secret[0]["snippet"].as_str().unwrap().contains("secret://"));

        let (st, _, _) = call_json(
            &mut app,
            "PATCH",
            &format!("/api/notes/{secret_note_id}"),
            Some(&alice_cookie),
            Some(json!({ "body_md": "企图覆盖", "base_version": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // owner 可删家庭协作笔记
        let (st, _, _) = call_json(
            &mut app,
            "DELETE",
            &format!("/api/notes/{fam_edit_id}"),
            Some(&owner_cookie),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::NO_CONTENT);

        // 5. 停用成员：owner 停用 alice 后，alice 旧 Cookie 立即 401 且无法再登录
        let (st, _, dis_res) = call_json(
            &mut app,
            "PATCH",
            &format!("/api/family/members/{alice_id}"),
            Some(&owner_cookie),
            Some(json!({ "status": "disabled" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(dis_res["status"], "disabled");

        let (st, _, _) =
            call_json(&mut app, "GET", "/api/notes", Some(&alice_cookie), None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        let alice_cap = crate::routes::auth::tests::solve_captcha_for_test(&mut app).await;
        let (st, _, _) = call_json(
            &mut app,
            "POST",
            "/api/auth/passphrase",
            None,
            Some(json!({ "username": "alice", "passphrase": "alice-secret-pass-1", "captcha_token": alice_cap })),
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
    }
}
