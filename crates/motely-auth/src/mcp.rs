use chrono::Utc;
use rand::RngCore;
use rusqlite::{params, Connection};
use serde::Serialize;
use uuid::Uuid;

use crate::family::OWNER_USER_ID;
use crate::session::hash_token;
use crate::AuthError;

const LAST_USED_TOUCH_INTERVAL_MS: i64 = 60_000;
/// 单篇 AI 协作链接默认有效期：24 小时
pub const DEFAULT_NOTE_GRANT_TTL_MS: i64 = 24 * 60 * 60 * 1000;
/// 单篇 AI 协作链接最大有效期：7 天
pub const MAX_NOTE_GRANT_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize)]
pub struct McpTokenInfo {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpNoteGrantInfo {
    pub id: String,
    pub note_id: String,
    pub note_title: String,
    pub source: String,
    pub mcp_token_id: Option<String>,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
    pub expires_at: Option<i64>,
}

/// 生成 MCP 接入 Token（格式 mtly_mcp_<48hex>），仅将 SHA-256 哈希写入数据库
pub fn create_mcp_token(
    conn: &Connection,
    name: &str,
) -> Result<(McpTokenInfo, String), AuthError> {
    create_mcp_token_for_user(conn, OWNER_USER_ID, name)
}

pub fn create_mcp_token_for_user(
    conn: &Connection,
    user_id: &str,
    name: &str,
) -> Result<(McpTokenInfo, String), AuthError> {
    let clean_name = name.trim();
    let final_name = if clean_name.is_empty() {
        "AI MCP Client"
    } else {
        clean_name
    };
    let now = Utc::now().timestamp_millis();
    let id = Uuid::new_v4().to_string();
    let mut raw = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut raw);
    let plain = format!("mtly_mcp_{}", hex::encode(raw));
    let hash = hash_token(&plain);

    conn.execute(
        "INSERT INTO mcp_tokens (id, name, token_hash, created_at, last_used_at, user_id)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
        params![&id, final_name, &hash, now, user_id],
    )?;

    Ok((
        McpTokenInfo {
            id,
            name: final_name.to_string(),
            created_at: now,
            last_used_at: None,
        },
        plain,
    ))
}

pub fn verify_mcp_token(conn: &Connection, bearer: &str) -> Result<Option<String>, AuthError> {
    Ok(verify_mcp_token_with_user(conn, bearer)?.map(|(id, _)| id))
}

pub fn verify_mcp_token_with_user(
    conn: &Connection,
    bearer: &str,
) -> Result<Option<(String, String)>, AuthError> {
    let trimmed = bearer.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let hash = hash_token(trimmed);
    let res = conn.query_row(
        "SELECT t.id, t.last_used_at, COALESCE(t.user_id, 'owner')
         FROM mcp_tokens t
         LEFT JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?1 AND (u.id IS NULL OR u.status = 'active')",
        params![hash],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, String>(2)?,
            ))
        },
    );
    match res {
        Ok((id, last_used, user_id)) => {
            let now = Utc::now().timestamp_millis();
            if last_used.map_or(true, |prev| now - prev >= LAST_USED_TOUCH_INTERVAL_MS) {
                let _ = conn.execute(
                    "UPDATE mcp_tokens SET last_used_at = ?1 WHERE id = ?2",
                    params![now, &id],
                );
            }
            Ok(Some((id, user_id)))
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn list_mcp_tokens(conn: &Connection) -> Result<Vec<McpTokenInfo>, AuthError> {
    list_mcp_tokens_for_user(conn, OWNER_USER_ID)
}

pub fn list_mcp_tokens_for_user(
    conn: &Connection,
    user_id: &str,
) -> Result<Vec<McpTokenInfo>, AuthError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, created_at, last_used_at FROM mcp_tokens WHERE user_id = ?1 ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok(McpTokenInfo {
            id: r.get(0)?,
            name: r.get(1)?,
            created_at: r.get(2)?,
            last_used_at: r.get(3)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn delete_mcp_token(conn: &Connection, id: &str) -> Result<bool, AuthError> {
    let n = conn.execute("DELETE FROM mcp_tokens WHERE id = ?1", params![id])?;
    Ok(n > 0)
}

pub fn delete_mcp_token_for_user(
    conn: &Connection,
    user_id: &str,
    id: &str,
) -> Result<bool, AuthError> {
    let n = conn.execute(
        "DELETE FROM mcp_tokens WHERE id = ?1 AND user_id = ?2",
        params![id, user_id],
    )?;
    Ok(n > 0)
}

/// 记录某篇笔记是由指定 MCP Token 新建的，使该 Token 可继续在本篇内自由读取与编辑
pub fn record_mcp_created_note(
    conn: &Connection,
    token_id: &str,
    note_id: &str,
) -> Result<String, AuthError> {
    let now = Utc::now().timestamp_millis();
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO mcp_note_grants (id, note_id, source, mcp_token_id, grant_hash, created_at, last_used_at, revoked_at, expires_at)
         VALUES (?1, ?2, 'created_by_mcp', ?3, NULL, ?4, ?4, NULL, NULL)",
        params![&id, note_id, token_id, now],
    )?;
    Ok(id)
}

/// 为指定普通笔记生成单篇 AI 协作授权码（格式 mtly_ng_<32hex>），默认 24 小时过期、仅存 SHA-256 哈希
pub fn create_note_ai_grant(
    conn: &Connection,
    note_id: &str,
    ttl_ms: Option<i64>,
) -> Result<(McpNoteGrantInfo, String), AuthError> {
    let row = conn.query_row(
        "SELECT title, is_locked, deleted_at FROM notes WHERE id = ?1",
        params![note_id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)? != 0,
                r.get::<_, Option<i64>>(2)?,
            ))
        },
    );
    let (note_title, is_locked, deleted_at) = match row {
        Ok(v) => v,
        Err(rusqlite::Error::QueryReturnedNoRows) => {
            return Err(AuthError::InvalidInput("目标笔记不存在".into()));
        }
        Err(e) => return Err(AuthError::Db(e)),
    };
    if deleted_at.is_some() {
        return Err(AuthError::InvalidInput("回收站中的笔记无法开启 AI 协作".into()));
    }
    if is_locked {
        return Err(AuthError::InvalidInput(
            "已上锁的 E2EE 私密笔记禁止生成 AI 协作链接".into(),
        ));
    }

    let now = Utc::now().timestamp_millis();
    let effective_ttl = ttl_ms
        .unwrap_or(DEFAULT_NOTE_GRANT_TTL_MS)
        .clamp(60_000, MAX_NOTE_GRANT_TTL_MS);
    let expires_at = Some(now.saturating_add(effective_ttl));
    let id = Uuid::new_v4().to_string();
    let mut raw = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut raw);
    let plain = format!("mtly_ng_{}", hex::encode(raw));
    let hash = hash_token(&plain);

    conn.execute(
        "INSERT INTO mcp_note_grants (id, note_id, source, mcp_token_id, grant_hash, created_at, last_used_at, revoked_at, expires_at)
         VALUES (?1, ?2, 'shared_link', NULL, ?3, ?4, NULL, NULL, ?5)",
        params![&id, note_id, &hash, now, expires_at],
    )?;

    Ok((
        McpNoteGrantInfo {
            id,
            note_id: note_id.to_string(),
            note_title,
            source: "shared_link".to_string(),
            mcp_token_id: None,
            created_at: now,
            last_used_at: None,
            expires_at,
        },
        plain,
    ))
}

fn touch_grant_last_used(conn: &Connection, grant_id: &str, last_used: Option<i64>, now: i64) {
    if last_used.map_or(true, |prev| now - prev >= LAST_USED_TOUCH_INTERVAL_MS) {
        let _ = conn.execute(
            "UPDATE mcp_note_grants SET last_used_at = ?1 WHERE id = ?2",
            params![now, grant_id],
        );
    }
}

/// 严格校验当前 MCP Token 是否有权读取/编辑指定笔记：
/// 1) 目标笔记必须存在、未在回收站、未上锁；
/// 2) 必须命中未撤销、未过期的单篇协作链接授权码（且首次使用后自动绑定到当前 MCP Token），
///    或者属于该 MCP Token 自己新建的笔记。
pub fn verify_note_access(
    conn: &Connection,
    token_id: &str,
    note_id: &str,
    grant_code: Option<&str>,
) -> Result<bool, AuthError> {
    let note_state = conn.query_row(
        "SELECT is_locked, deleted_at FROM notes WHERE id = ?1",
        params![note_id],
        |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, Option<i64>>(1)?)),
    );
    match note_state {
        Ok((is_locked, deleted_at)) => {
            if is_locked || deleted_at.is_some() {
                return Ok(false);
            }
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(false),
        Err(e) => return Err(AuthError::Db(e)),
    }

    let now = Utc::now().timestamp_millis();

    if let Some(code) = grant_code.map(str::trim).filter(|s| !s.is_empty()) {
        let hash = hash_token(code);
        let hit = conn.query_row(
            "SELECT id, mcp_token_id, expires_at, last_used_at
             FROM mcp_note_grants
             WHERE note_id = ?1 AND source = 'shared_link' AND grant_hash = ?2 AND revoked_at IS NULL
             LIMIT 1",
            params![note_id, hash],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                ))
            },
        );
        match hit {
            Ok((gid, bound_token_id, expires_at, last_used)) => {
                if expires_at.is_some_and(|exp| now > exp) {
                    return Ok(false);
                }
                match bound_token_id {
                    None => {
                        // TOFU 首次使用绑定：原子占用，避免两个不同 Token 并发抢绑
                        let updated = conn.execute(
                            "UPDATE mcp_note_grants
                             SET mcp_token_id = ?1, last_used_at = ?2
                             WHERE id = ?3 AND mcp_token_id IS NULL",
                            params![token_id, now, &gid],
                        )?;
                        if updated == 1 {
                            return Ok(true);
                        }
                        let winner: Option<String> = conn
                            .query_row(
                                "SELECT mcp_token_id FROM mcp_note_grants WHERE id = ?1",
                                params![&gid],
                                |r| r.get(0),
                            )
                            .ok()
                            .flatten();
                        if winner.as_deref() == Some(token_id) {
                            touch_grant_last_used(conn, &gid, last_used, now);
                            return Ok(true);
                        }
                        return Ok(false);
                    }
                    Some(bound) => {
                        if bound == token_id {
                            touch_grant_last_used(conn, &gid, last_used, now);
                            return Ok(true);
                        }
                        return Ok(false);
                    }
                }
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => {}
            Err(e) => return Err(AuthError::Db(e)),
        }
    }

    let own_hit = conn.query_row(
        "SELECT id, last_used_at
         FROM mcp_note_grants
         WHERE note_id = ?1
           AND source = 'created_by_mcp'
           AND mcp_token_id = ?2
           AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?3)
         LIMIT 1",
        params![note_id, token_id, now],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
    );
    match own_hit {
        Ok((gid, last_used)) => {
            touch_grant_last_used(conn, &gid, last_used, now);
            Ok(true)
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn list_active_note_grants(conn: &Connection) -> Result<Vec<McpNoteGrantInfo>, AuthError> {
    list_active_note_grants_for_user(conn, OWNER_USER_ID)
}

pub fn list_active_note_grants_for_user(
    conn: &Connection,
    user_id: &str,
) -> Result<Vec<McpNoteGrantInfo>, AuthError> {
    let now = Utc::now().timestamp_millis();
    let mut stmt = conn.prepare(
        "SELECT g.id, g.note_id, n.title, g.source, g.mcp_token_id, g.created_at, g.last_used_at, g.expires_at
         FROM mcp_note_grants g
         JOIN notes n ON n.id = g.note_id
         LEFT JOIN mcp_tokens t ON t.id = g.mcp_token_id
         WHERE g.revoked_at IS NULL
           AND n.deleted_at IS NULL
           AND n.is_locked = 0
           AND (g.expires_at IS NULL OR g.expires_at > ?1)
           AND (COALESCE(n.owner_id, 'owner') = ?2 OR COALESCE(t.user_id, '') = ?2)
         ORDER BY g.created_at DESC",
    )?;
    let rows = stmt.query_map(params![now, user_id], |r| {
        Ok(McpNoteGrantInfo {
            id: r.get(0)?,
            note_id: r.get(1)?,
            note_title: r.get(2)?,
            source: r.get(3)?,
            mcp_token_id: r.get(4)?,
            created_at: r.get(5)?,
            last_used_at: r.get(6)?,
            expires_at: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn revoke_note_grant(conn: &Connection, grant_id: &str) -> Result<bool, AuthError> {
    let now = Utc::now().timestamp_millis();
    let n = conn.execute(
        "UPDATE mcp_note_grants SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
        params![now, grant_id],
    )?;
    Ok(n > 0)
}

pub fn revoke_note_grant_for_user(
    conn: &Connection,
    user_id: &str,
    grant_id: &str,
) -> Result<bool, AuthError> {
    let now = Utc::now().timestamp_millis();
    let n = conn.execute(
        "UPDATE mcp_note_grants
         SET revoked_at = ?1
         WHERE id = ?2
           AND revoked_at IS NULL
           AND (
             note_id IN (SELECT id FROM notes WHERE COALESCE(owner_id, 'owner') = ?3)
             OR mcp_token_id IN (SELECT id FROM mcp_tokens WHERE COALESCE(user_id, 'owner') = ?3)
           )",
        params![now, grant_id, user_id],
    )?;
    Ok(n > 0)
}

pub fn revoke_all_grants_for_note(conn: &Connection, note_id: &str) -> Result<usize, AuthError> {
    let now = Utc::now().timestamp_millis();
    let n = conn.execute(
        "UPDATE mcp_note_grants
         SET revoked_at = ?1
         WHERE note_id = ?2 AND source = 'shared_link' AND revoked_at IS NULL",
        params![now, note_id],
    )?;
    Ok(n)
}

pub fn revoke_all_shared_grants(conn: &Connection) -> Result<usize, AuthError> {
    revoke_all_shared_grants_for_user(conn, OWNER_USER_ID)
}

pub fn revoke_all_shared_grants_for_user(
    conn: &Connection,
    user_id: &str,
) -> Result<usize, AuthError> {
    let now = Utc::now().timestamp_millis();
    let n = conn.execute(
        "UPDATE mcp_note_grants
         SET revoked_at = ?1
         WHERE source = 'shared_link'
           AND revoked_at IS NULL
           AND note_id IN (SELECT id FROM notes WHERE COALESCE(owner_id, 'owner') = ?2)",
        params![now, user_id],
    )?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use motely_core::model::{CreateNoteInput, LockNoteInput};
    use motely_core::MotelyCore;
    use tempfile::tempdir;

    use super::*;

    #[test]
    fn mcp_token_tofu_binding_ttl_and_isolation_work() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        let existing = core
            .create_note(CreateNoteInput {
                title: "私人旧笔记".into(),
                body_md: "机密内容".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        let other = core
            .create_note(CreateNoteInput {
                title: "另一篇笔记".into(),
                body_md: "不能越权访问".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        let ai_created = core
            .create_note(CreateNoteInput {
                title: "AI 新建笔记".into(),
                body_md: "内容\n\n#AI".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        let db = core.db().lock().unwrap();
        let (tok_a, plain_a) = create_mcp_token(db.conn(), "Cursor").unwrap();
        let (tok_b, _plain_b) = create_mcp_token(db.conn(), "Claude").unwrap();
        assert!(plain_a.starts_with("mtly_mcp_"));
        assert_eq!(verify_mcp_token(db.conn(), &plain_a).unwrap(), Some(tok_a.id.clone()));

        record_mcp_created_note(db.conn(), &tok_a.id, &ai_created.id).unwrap();

        // A 自己建的笔记可访问，但 B 不能访问，且旧笔记无 grant 不能访问
        assert!(verify_note_access(db.conn(), &tok_a.id, &ai_created.id, None).unwrap());
        assert!(!verify_note_access(db.conn(), &tok_b.id, &ai_created.id, None).unwrap());
        assert!(!verify_note_access(db.conn(), &tok_a.id, &existing.id, None).unwrap());

        // 为 existing 签发单篇协作链接：首次使用自动绑定到 tok_a（TOFU），绑定后 tok_b 拿同一链接也无法访问
        let (grant_info, plain_grant) = create_note_ai_grant(db.conn(), &existing.id, None).unwrap();
        assert!(plain_grant.starts_with("mtly_ng_"));
        assert!(grant_info.expires_at.is_some());
        assert!(verify_note_access(db.conn(), &tok_a.id, &existing.id, Some(&plain_grant)).unwrap());
        assert!(verify_note_access(db.conn(), &tok_a.id, &existing.id, Some(&plain_grant)).unwrap());
        assert!(!verify_note_access(db.conn(), &tok_b.id, &existing.id, Some(&plain_grant)).unwrap());
        // 拿着 existing 的 grant 不能跨笔记访问 other
        assert!(!verify_note_access(db.conn(), &tok_a.id, &other.id, Some(&plain_grant)).unwrap());

        assert_eq!(list_active_note_grants(db.conn()).unwrap().len(), 2);

        // 验证过期校验：手动将 expires_at 改为已过期时间戳，立即拦截且不再出现在 active 列表
        let expired_ts = Utc::now().timestamp_millis() - 1000;
        db.conn()
            .execute(
                "UPDATE mcp_note_grants SET expires_at = ?1 WHERE id = ?2",
                params![expired_ts, &grant_info.id],
            )
            .unwrap();
        assert!(!verify_note_access(db.conn(), &tok_a.id, &existing.id, Some(&plain_grant)).unwrap());
        assert_eq!(list_active_note_grants(db.conn()).unwrap().len(), 1);

        // 再签发一条并测试一键撤销全部 shared_link
        let (_, plain_grant_2) = create_note_ai_grant(db.conn(), &existing.id, Some(3600_000)).unwrap();
        assert!(verify_note_access(db.conn(), &tok_b.id, &existing.id, Some(&plain_grant_2)).unwrap());
        assert_eq!(revoke_all_shared_grants(db.conn()).unwrap(), 2);
        assert!(!verify_note_access(db.conn(), &tok_b.id, &existing.id, Some(&plain_grant_2)).unwrap());

        // 吊销 token_a 后其 token 失效
        assert!(delete_mcp_token(db.conn(), &tok_a.id).unwrap());
        assert!(verify_mcp_token(db.conn(), &plain_a).unwrap().is_none());
    }

    #[test]
    fn locked_note_cannot_issue_ai_grant_or_be_accessed() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let locked = core
            .create_note(CreateNoteInput {
                title: "上锁笔记".into(),
                body_md: "ciphertext".into(),
                notebook_id: None,
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        core.lock_note(
            &locked.id,
            LockNoteInput {
            title_hint: None,
                title_placeholder: None,
                ciphertext: "deadbeef01020304".into(),
                enc_nonce: "00112233445566778899aabb".into(),
                base_version: locked.version,
            },
        )
        .unwrap();

        let db = core.db().lock().unwrap();
        let (tok, _) = create_mcp_token(db.conn(), "Agent").unwrap();
        let err = create_note_ai_grant(db.conn(), &locked.id, None).unwrap_err();
        assert!(matches!(err, AuthError::InvalidInput(_)));
        assert!(!verify_note_access(db.conn(), &tok.id, &locked.id, None).unwrap());
    }
}
