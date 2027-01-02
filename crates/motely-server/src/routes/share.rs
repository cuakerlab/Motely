use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use chrono::Utc;
use rand::RngCore;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use motely_auth::audit::record_audit_for_user;
use motely_core::model::{AttachmentMeta, CoreError};

use crate::middleware::AuthedSession;
use crate::routes::auth::client_ip;
use crate::routes::mcp::resolve_base_url;
use crate::routes::{serve_attachment_response, ApiError, AppState, AttachmentQuery};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_SHARE_TTL_DAYS: i64 = 3650;

#[derive(Debug, Clone, Serialize)]
pub struct NoteShareInfo {
    pub id: String,
    pub note_id: String,
    pub note_title: String,
    pub token: String,
    pub share_url: String,
    pub created_at: i64,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicShareNote {
    pub id: String,
    pub title: String,
    pub body_md: String,
    pub updated_at: i64,
    pub tags: Vec<String>,
    pub attachments: Vec<AttachmentMeta>,
    pub share_expires_at: Option<i64>,
}

#[derive(Debug, Deserialize, Default)]
pub struct UpsertNoteShareReq {
    pub ttl_days: Option<i64>,
    pub rotate: Option<bool>,
}

fn build_share_url(base_url: Option<&str>, token: &str) -> String {
    match base_url {
        Some(base) => format!("{base}/s/{token}"),
        None => format!("/s/{token}"),
    }
}

fn generate_share_token() -> String {
    let mut raw = [0u8; 18];
    rand::thread_rng().fill_bytes(&mut raw);
    hex::encode(raw)
}

/// 隐藏公开分享正文中的保险库引用（` ```secret:...``` ` 块、`secret://<id>` 或 `[name](secret://<id>)`）
pub fn sanitize_public_markdown(body_md: &str) -> String {
    // 1. 先按行剥离 ```secret:<item-id> ... ``` 围栏块
    let mut pre_lines: Vec<&str> = Vec::new();
    let mut in_secret_fence = false;
    for line in body_md.lines() {
        let trimmed = line.trim();
        if !in_secret_fence && trimmed.starts_with("```secret:") {
            in_secret_fence = true;
            pre_lines.push("[私密引用已隐藏]");
            continue;
        }
        if in_secret_fence {
            if trimmed.starts_with("```") {
                in_secret_fence = false;
            }
            continue;
        }
        pre_lines.push(line);
    }
    let stripped = pre_lines.join("\n");

    let mut out = String::with_capacity(stripped.len());
    let mut rest = stripped.as_str();

    while let Some(idx) = rest.find("secret://") {
        // 检查是否是 Markdown 链接形式 `[label](secret://...)`
        if idx >= 2 && rest[..idx].ends_with("](") {
            let prefix = &rest[..idx - 2];
            if let Some(open_bracket) = prefix.rfind('[') {
                // 只在同一行内匹配，避免误吞跨行文本
                if !prefix[open_bracket..].contains('\n') {
                    let after_scheme = &rest[idx..];
                    if let Some(close_paren) = after_scheme.find(')') {
                        if !after_scheme[..close_paren].contains('\n') {
                            out.push_str(&prefix[..open_bracket]);
                            out.push_str("[私密引用已隐藏]");
                            rest = &after_scheme[close_paren + 1..];
                            continue;
                        }
                    }
                }
            }
        }

        out.push_str(&rest[..idx]);
        out.push_str("[私密引用已隐藏]");
        let after = &rest[idx + "secret://".len()..];
        let token_len = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .unwrap_or(after.len());
        rest = &after[token_len..];
    }

    out.push_str(rest);
    if body_md.ends_with('\n') && !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn validate_share_token_format(token: &str) -> bool {
    let t = token.trim();
    !t.is_empty()
        && t.len() <= 128
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn lookup_valid_share_note(
    conn: &rusqlite::Connection,
    token: &str,
    now: i64,
) -> Result<Option<(String, Option<i64>)>, rusqlite::Error> {
    if !validate_share_token_format(token) {
        return Ok(None);
    }
    let res = conn.query_row(
        "SELECT s.note_id, s.expires_at
         FROM note_shares s
         JOIN notes n ON n.id = s.note_id
         WHERE s.token = ?1
           AND s.revoked_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > ?2)
           AND n.deleted_at IS NULL
           AND n.is_locked = 0
         LIMIT 1",
        params![token.trim(), now],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
    );
    match res {
        Ok(v) => Ok(Some(v)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e),
    }
}

// ============================================================================
// 受保护的笔记分享管理接口（需登录会话）
// ============================================================================

pub async fn get_note_share(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(note_id): Path<String>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let _note = st
        .core
        .get_note_for_user(&session.user_id, session.is_owner(), &note_id)?;
    let now = Utc::now().timestamp_millis();
    let base_url = resolve_base_url(&st, &headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;

    let row = db.conn().query_row(
        "SELECT s.id, s.note_id, n.title, s.token, s.created_at, s.expires_at
         FROM note_shares s
         JOIN notes n ON n.id = s.note_id
         WHERE s.note_id = ?1
           AND s.revoked_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > ?2)
           AND n.deleted_at IS NULL
           AND n.is_locked = 0
         ORDER BY s.created_at DESC
         LIMIT 1",
        params![&note_id, now],
        |r| {
            let tok: String = r.get(3)?;
            Ok(NoteShareInfo {
                id: r.get(0)?,
                note_id: r.get(1)?,
                note_title: r.get(2)?,
                share_url: build_share_url(base_url.as_deref(), &tok),
                token: tok,
                created_at: r.get(4)?,
                expires_at: r.get(5)?,
            })
        },
    );

    match row {
        Ok(info) => Ok(Json(json!({ "active": true, "share": info }))),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(Json(json!({ "active": false, "share": null }))),
        Err(e) => Err(ApiError(CoreError::Db(e))),
    }
}

pub async fn upsert_note_share(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(note_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<impl IntoResponse, ApiError> {
    let req: UpsertNoteShareReq = if body.iter().any(|b| !b.is_ascii_whitespace()) {
        serde_json::from_slice(&body)
            .map_err(|e| CoreError::InvalidInput(format!("参数格式错误: {e}")))?
    } else {
        UpsertNoteShareReq::default()
    };

    let note = match st
        .core
        .get_note_for_user(&session.user_id, session.is_owner(), &note_id)
    {
        Ok(n) => n,
        Err(CoreError::NotFound(_)) => {
            // 保留原始提示对已上锁/回收站/不存在笔记的细分
            let db = st
                .core
                .db()
                .lock()
                .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let meta = db
                .conn()
                .query_row(
                    "SELECT is_locked, deleted_at, COALESCE(owner_id, 'owner') FROM notes WHERE id = ?1",
                    params![&note_id],
                    |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, Option<i64>>(1)?, r.get::<_, String>(2)?)),
                )
                .ok();
            if let Some((locked, del, owner)) = meta {
                if owner == session.user_id {
                    if del.is_some() {
                        return Err(CoreError::InvalidInput("回收站中的笔记无法公开分享".into()).into());
                    }
                    if locked {
                        return Err(CoreError::InvalidInput("已上锁的 E2EE 私密笔记禁止公开分享".into()).into());
                    }
                }
            }
            return Err(CoreError::NotFound("目标笔记不存在".into()).into());
        }
        Err(e) => return Err(e.into()),
    };
    if note.is_locked {
        return Err(CoreError::InvalidInput("已上锁的 E2EE 私密笔记禁止公开分享".into()).into());
    }
    if !(note.owner_id == session.user_id
        || note.can_edit
        || (session.is_owner() && note.visibility != "private"))
    {
        return Err(CoreError::Forbidden("无权管理该笔记的公开分享".into()).into());
    }

    let now = Utc::now().timestamp_millis();
    let expires_at = req
        .ttl_days
        .filter(|d| *d > 0)
        .map(|d| now.saturating_add(d.min(MAX_SHARE_TTL_DAYS).saturating_mul(DAY_MS)));
    let rotate = req.rotate.unwrap_or(false);
    let ip = client_ip(&headers);
    let base_url = resolve_base_url(&st, &headers);
    let note_title = note.title;

    let mut db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;

    let tx = db.conn_mut().transaction()?;

    let existing = if !rotate {
        tx.query_row(
            "SELECT id, token, created_at
             FROM note_shares
             WHERE note_id = ?1
               AND revoked_at IS NULL
               AND (expires_at IS NULL OR expires_at > ?2)
             ORDER BY created_at DESC
             LIMIT 1",
            params![&note_id, now],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
        )
        .ok()
    } else {
        None
    };

    let info = if let Some((id, token, created_at)) = existing {
        tx.execute(
            "UPDATE note_shares SET expires_at = ?1 WHERE id = ?2",
            params![expires_at, &id],
        )?;
        NoteShareInfo {
            id,
            note_id: note_id.clone(),
            note_title,
            share_url: build_share_url(base_url.as_deref(), &token),
            token,
            created_at,
            expires_at,
        }
    } else {
        tx.execute(
            "UPDATE note_shares SET revoked_at = ?1 WHERE note_id = ?2 AND revoked_at IS NULL",
            params![now, &note_id],
        )?;
        let id = Uuid::new_v4().to_string();
        let token = generate_share_token();
        tx.execute(
            "INSERT INTO note_shares (id, note_id, token, created_at, expires_at, revoked_at, created_by)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)",
            params![&id, &note_id, &token, now, expires_at, &session.user_id],
        )?;
        NoteShareInfo {
            id,
            note_id: note_id.clone(),
            note_title,
            share_url: build_share_url(base_url.as_deref(), &token),
            token,
            created_at: now,
            expires_at,
        }
    };

    tx.commit()?;

    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("更新笔记公开分享：{note_id}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );

    Ok((StatusCode::CREATED, Json(json!({ "active": true, "share": info }))))
}

pub async fn revoke_note_share(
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
        return Err(CoreError::Forbidden("无权停止该笔记的公开分享".into()).into());
    }
    let now = Utc::now().timestamp_millis();
    let ip = client_ip(&headers);
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let n = db.conn().execute(
        "UPDATE note_shares SET revoked_at = ?1 WHERE note_id = ?2 AND revoked_at IS NULL",
        params![now, &note_id],
    )?;
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("停止笔记公开分享：{note_id}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true, "revoked": n })))
}

pub async fn list_active_shares(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let now = Utc::now().timestamp_millis();
    let base_url = resolve_base_url(&st, &headers);
    let is_owner_flag = i64::from(session.is_owner());
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let mut stmt = db.conn().prepare(
        "SELECT s.id, s.note_id, n.title, s.token, s.created_at, s.expires_at
         FROM note_shares s
         JOIN notes n ON n.id = s.note_id
         WHERE s.revoked_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > ?1)
           AND n.deleted_at IS NULL
           AND n.is_locked = 0
           AND (COALESCE(n.owner_id, 'owner') = ?2
                OR COALESCE(s.created_by, 'owner') = ?2
                OR (?3 = 1 AND COALESCE(n.visibility, 'private') != 'private'))
         ORDER BY s.created_at DESC",
    )?;
    let rows = stmt.query_map(params![now, &session.user_id, is_owner_flag], |r| {
        let tok: String = r.get(3)?;
        Ok(NoteShareInfo {
            id: r.get(0)?,
            note_id: r.get(1)?,
            note_title: r.get(2)?,
            share_url: build_share_url(base_url.as_deref(), &tok),
            token: tok,
            created_at: r.get(4)?,
            expires_at: r.get(5)?,
        })
    })?;
    let mut list = Vec::new();
    for r in rows {
        list.push(r?);
    }
    Ok(Json(list))
}

pub async fn revoke_share_by_id(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(share_id): Path<String>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let now = Utc::now().timestamp_millis();
    let ip = client_ip(&headers);
    let is_owner_flag = i64::from(session.is_owner());
    let db = st
        .core
        .db()
        .lock()
        .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
    let n = db.conn().execute(
        "UPDATE note_shares
         SET revoked_at = ?1
         WHERE id = ?2
           AND revoked_at IS NULL
           AND (COALESCE(created_by, 'owner') = ?3
                OR note_id IN (
                    SELECT id FROM notes
                    WHERE COALESCE(owner_id, 'owner') = ?3
                       OR (?4 = 1 AND COALESCE(visibility, 'private') != 'private')
                       OR (is_locked = 0 AND COALESCE(visibility, 'private') = 'family_edit')
                ))",
        params![now, &share_id, &session.user_id, is_owner_flag],
    )?;
    if n == 0 {
        return Err(CoreError::NotFound("分享记录不存在或已停止".into()).into());
    }
    let _ = record_audit_for_user(
        db.conn(),
        Some(&session.user_id),
        &format!("停止公开分享：{share_id}"),
        Some(&session.device_id),
        Some(&ip),
        true,
    );
    Ok(Json(json!({ "ok": true })))
}

// ============================================================================
// 免鉴权公开分享只读接口（严格单篇笔记与关联非加密附件隔离）
// ============================================================================

pub async fn get_public_share(
    State(st): State<AppState>,
    Path(token): Path<String>,
) -> Result<Response, ApiError> {
    let now = Utc::now().timestamp_millis();
    let hit = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        lookup_valid_share_note(db.conn(), &token, now)?
    };
    let Some((note_id, share_expires_at)) = hit else {
        return Err(CoreError::NotFound("分享链接不存在、已过期或已停止分享".into()).into());
    };

    let core = st.core.clone();
    let note = tokio::task::spawn_blocking(move || core.get_note(&note_id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    if note.is_locked {
        return Err(CoreError::NotFound("分享链接不存在、已过期或已停止分享".into()).into());
    }

    let safe_attachments: Vec<AttachmentMeta> = note
        .attachments
        .into_iter()
        .filter(|a| !a.e2ee)
        .collect();

    Ok((
        StatusCode::OK,
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(PublicShareNote {
            id: note.id,
            title: note.title,
            body_md: sanitize_public_markdown(&note.body_md),
            updated_at: note.updated_at,
            tags: note.tags,
            attachments: safe_attachments,
            share_expires_at,
        }),
    )
        .into_response())
}

pub async fn get_public_share_attachment(
    State(st): State<AppState>,
    req_headers: HeaderMap,
    Path((token, sha256)): Path<(String, String)>,
    Query(query): Query<AttachmentQuery>,
) -> Result<Response, ApiError> {
    let now = Utc::now().timestamp_millis();
    let allowed = {
        let db = st
            .core
            .db()
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let Some((note_id, _)) = lookup_valid_share_note(db.conn(), &token, now)? else {
            return Err(CoreError::NotFound("分享链接不存在、已过期或已停止分享".into()).into());
        };
        let attached_and_plain: i64 = db.conn().query_row(
            "SELECT count(*)
             FROM note_attachments na
             JOIN attachments a ON a.sha256 = na.sha256
             WHERE na.note_id = ?1 AND na.sha256 = ?2 AND a.e2ee = 0",
            params![&note_id, &sha256],
            |r| r.get(0),
        )?;
        attached_and_plain > 0
    };

    if !allowed {
        return Err(CoreError::NotFound("该附件未随本分享开放访问".into()).into());
    }

    serve_attachment_response(&st, &req_headers, &sha256, query.w, "private, max-age=300").await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::router::build_router;
    use motely_auth::pairing::PairingManager;
    use motely_auth::ratelimit::LoginRateLimiter;
    use motely_auth::session::create_session;
    use motely_auth::setup::SetupTokenManager;
    use motely_core::model::{CreateNoteInput, LockNoteInput};
    use motely_core::MotelyCore;
    use tempfile::tempdir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn make_state() -> (tempfile::TempDir, AppState, AuthedSession) {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let tok = {
            let db = core.db().lock().unwrap();
            let (t, _) = create_session(db.conn(), "TestMac", "desktop", 30).unwrap();
            t
        };
        let st = AppState {
            core,
            setup_tokens: SetupTokenManager::new(),
            rate_limiter: LoginRateLimiter::new(),
            captcha: crate::captcha::CaptchaManager::new(),
            pairing: PairingManager::new(),
            pending_totp: Default::default(),
            public_domain: Some("notes.example.com".to_string()),
        };
        let session = AuthedSession {
            token: tok,
            device_id: "dev-1".into(),
            last_step_up_at: Utc::now().timestamp_millis(),
            user_id: "owner".into(),
            role: "owner".into(),
        };
        (dir, st, session)
    }

    #[test]
    fn sanitize_public_markdown_hides_secret_refs() {
        let src = "配置：[数据库密码](secret://item-123)\n备用：secret://item-456\n```secret:vault-999\nplaceholder\n```\n保留图片：![图](attachment://abc)";
        let sanitized = sanitize_public_markdown(src);
        assert_eq!(
            sanitized,
            "配置：[私密引用已隐藏]\n备用：[私密引用已隐藏]\n[私密引用已隐藏]\n保留图片：![图](attachment://abc)"
        );
    }

    #[tokio::test]
    async fn public_share_isolates_notes_and_attachments_and_unshared_a_requires_auth() {
        let (_dir, st, sess) = make_state();

        // 准备两张测试 PNG（足够写入两个不同 sha256 的附件）
        let img_a_bytes = {
            let mut img = image::RgbaImage::new(20, 20);
            for p in img.pixels_mut() {
                *p = image::Rgba([240, 60, 60, 255]);
            }
            let mut buf = Vec::new();
            image::DynamicImage::ImageRgba8(img)
                .write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Png)
                .unwrap();
            buf
        };
        let img_b_bytes = {
            let mut img = image::RgbaImage::new(20, 20);
            for p in img.pixels_mut() {
                *p = image::Rgba([40, 120, 240, 255]);
            }
            let mut buf = Vec::new();
            image::DynamicImage::ImageRgba8(img)
                .write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Png)
                .unwrap();
            buf
        };

        let meta_a = st.core.save_attachment("a.png", &img_a_bytes).unwrap();
        let meta_b = st.core.save_attachment("b.png", &img_b_bytes).unwrap();
        let meta_e2ee = st
            .core
            .save_e2ee_attachment(
                "secret.png",
                "image/png",
                true,
                "00112233445566778899aabb",
                b"ciphertext",
            )
            .unwrap();

        let shared_note = st
            .core
            .create_note(CreateNoteInput {
                title: "公开分享笔记".into(),
                body_md: format!(
                    "正文内容\n\n![图A](attachment://{})\n\n[密码](secret://v1)\n\n![加密](attachment://{})",
                    meta_a.sha256, meta_e2ee.sha256
                ),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        let unshared_note = st
            .core
            .create_note(CreateNoteInput {
                title: "未分享私人笔记".into(),
                body_md: format!("私密内容\n\n![图B](attachment://{})\n", meta_b.sha256),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        // 1. 验证原接口 /a/:sha256 无鉴权直接返回 401（即使是未分享笔记的图片）
        let router = build_router(
            st.core.clone(),
            None,
            SetupTokenManager::new(),
            Some("notes.example.com".into()),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let req = format!(
            "GET /a/{} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
            meta_b.sha256
        );
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut resp_str = String::new();
        stream.read_to_string(&mut resp_str).await.unwrap();
        assert!(resp_str.starts_with("HTTP/1.1 401"), "unexpected response: {resp_str}");
        srv.abort();

        // 2. 创建分享链接并免鉴权访问公开正文与本篇图片
        let create_res = upsert_note_share(
            State(st.clone()),
            Extension(sess.clone()),
            Path(shared_note.id.clone()),
            HeaderMap::new(),
            Bytes::from_static(br#"{"ttl_days":7}"#),
        )
        .await
        .unwrap_or_else(|e| panic!("upsert failed: {}", e.0))
        .into_response();
        assert_eq!(create_res.status(), StatusCode::CREATED);
        let create_body = axum::body::to_bytes(create_res.into_body(), 64 * 1024)
            .await
            .unwrap();
        let create_json: serde_json::Value = serde_json::from_slice(&create_body).unwrap();
        let share_token = create_json["share"]["token"].as_str().unwrap().to_string();

        let pub_res = get_public_share(State(st.clone()), Path(share_token.clone()))
            .await
            .unwrap_or_else(|e| panic!("get_public_share failed: {}", e.0));
        assert_eq!(pub_res.status(), StatusCode::OK);
        let pub_body = axum::body::to_bytes(pub_res.into_body(), 64 * 1024)
            .await
            .unwrap();
        let pub_json: serde_json::Value = serde_json::from_slice(&pub_body).unwrap();
        assert!(!pub_json["body_md"].as_str().unwrap().contains("secret://"));
        assert!(pub_json["body_md"].as_str().unwrap().contains("[私密引用已隐藏]"));
        assert_eq!(pub_json["attachments"].as_array().unwrap().len(), 1);
        assert_eq!(pub_json["attachments"][0]["sha256"], meta_a.sha256);

        // 3. 本篇普通图片可免鉴权读取（含 ETag/304），其他未分享笔记图片及 E2EE 附件均返回错误
        let img_a_res = get_public_share_attachment(
            State(st.clone()),
            HeaderMap::new(),
            Path((share_token.clone(), meta_a.sha256.clone())),
            Query(AttachmentQuery { w: Some(1200) }),
        )
        .await
        .unwrap_or_else(|e| panic!("img_a failed: {}", e.0));
        assert_eq!(img_a_res.status(), StatusCode::OK);
        let etag = img_a_res
            .headers()
            .get(axum::http::header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();

        let mut inm_hdr = HeaderMap::new();
        inm_hdr.insert(
            axum::http::header::IF_NONE_MATCH,
            axum::http::HeaderValue::from_str(&etag).unwrap(),
        );
        let img_a_304 = get_public_share_attachment(
            State(st.clone()),
            inm_hdr,
            Path((share_token.clone(), meta_a.sha256.clone())),
            Query(AttachmentQuery { w: Some(1200) }),
        )
        .await
        .unwrap_or_else(|e| panic!("304 failed: {}", e.0));
        assert_eq!(img_a_304.status(), StatusCode::NOT_MODIFIED);

        // 跨笔记读取未分享笔记图片 meta_b -> 拒绝
        let cross_err = get_public_share_attachment(
            State(st.clone()),
            HeaderMap::new(),
            Path((share_token.clone(), meta_b.sha256.clone())),
            Query(AttachmentQuery { w: None }),
        )
        .await
        .err()
        .expect("cross-note image must fail");
        assert!(matches!(cross_err.0, CoreError::NotFound(_)));

        // 读取本篇 E2EE 加密图片 -> 拒绝
        let e2ee_err = get_public_share_attachment(
            State(st.clone()),
            HeaderMap::new(),
            Path((share_token.clone(), meta_e2ee.sha256.clone())),
            Query(AttachmentQuery { w: None }),
        )
        .await
        .err()
        .expect("e2ee image must fail");
        assert!(matches!(e2ee_err.0, CoreError::NotFound(_)));

        // 4. 停止分享后原 token 失效
        revoke_note_share(
            State(st.clone()),
            Extension(sess.clone()),
            Path(shared_note.id.clone()),
            HeaderMap::new(),
        )
        .await
        .unwrap_or_else(|e| panic!("revoke failed: {}", e.0));

        let revoked_err = get_public_share(State(st.clone()), Path(share_token.clone()))
            .await
            .err()
            .expect("revoked share must fail");
        assert!(matches!(revoked_err.0, CoreError::NotFound(_)));

        // 5. 上锁笔记禁止创建公开分享
        st.core
            .lock_note(
                &unshared_note.id,
                LockNoteInput {
                title_hint: None,
                    title_placeholder: None,
                    ciphertext: "deadbeef01020304".into(),
                    enc_nonce: "00112233445566778899aabb".into(),
                    base_version: unshared_note.version,
                },
            )
            .unwrap();
        let locked_err = upsert_note_share(
            State(st.clone()),
            Extension(sess),
            Path(unshared_note.id),
            HeaderMap::new(),
            Bytes::new(),
        )
        .await
        .err()
        .expect("locked note share must fail");
        assert!(matches!(locked_err.0, CoreError::InvalidInput(_)));
    }
}
