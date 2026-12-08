use chrono::Utc;
use rand::RngCore;
use rusqlite::{params, Connection};
use serde::Serialize;
use uuid::Uuid;

use crate::family::OWNER_USER_ID;
use crate::session::hash_token;
use crate::AuthError;

#[derive(Debug, Clone, Serialize)]
pub struct CaptureTokenInfo {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}

/// 生成 Append-only 速记 Token（格式 mtly_cap_<32hex>），仅将 SHA-256 哈希写入数据库
pub fn create_capture_token(
    conn: &Connection,
    name: &str,
) -> Result<(CaptureTokenInfo, String), AuthError> {
    create_capture_token_for_user(conn, OWNER_USER_ID, name)
}

pub fn create_capture_token_for_user(
    conn: &Connection,
    user_id: &str,
    name: &str,
) -> Result<(CaptureTokenInfo, String), AuthError> {
    let now = Utc::now().timestamp_millis();
    let id = Uuid::new_v4().to_string();
    let mut raw = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut raw);
    let plain = format!("mtly_cap_{}", hex::encode(raw));
    let hash = hash_token(&plain);

    conn.execute(
        "INSERT INTO capture_tokens (id, name, token_hash, created_at, last_used_at, user_id)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
        params![&id, name, &hash, now, user_id],
    )?;

    Ok((
        CaptureTokenInfo {
            id,
            name: name.to_string(),
            created_at: now,
            last_used_at: None,
        },
        plain,
    ))
}

pub fn verify_capture_token(conn: &Connection, bearer: &str) -> Result<Option<String>, AuthError> {
    Ok(verify_capture_token_with_user(conn, bearer)?.map(|(id, _)| id))
}

pub fn verify_capture_token_with_user(
    conn: &Connection,
    bearer: &str,
) -> Result<Option<(String, String)>, AuthError> {
    let hash = hash_token(bearer.trim());
    let res = conn.query_row(
        "SELECT c.id, COALESCE(c.user_id, 'owner')
         FROM capture_tokens c
         LEFT JOIN users u ON u.id = c.user_id
         WHERE c.token_hash = ?1 AND (u.id IS NULL OR u.status = 'active')",
        params![hash],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    );
    match res {
        Ok((id, user_id)) => {
            let now = Utc::now().timestamp_millis();
            let _ = conn.execute(
                "UPDATE capture_tokens SET last_used_at = ?1 WHERE id = ?2",
                params![now, &id],
            );
            Ok(Some((id, user_id)))
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn list_capture_tokens(conn: &Connection) -> Result<Vec<CaptureTokenInfo>, AuthError> {
    list_capture_tokens_for_user(conn, OWNER_USER_ID)
}

pub fn list_capture_tokens_for_user(
    conn: &Connection,
    user_id: &str,
) -> Result<Vec<CaptureTokenInfo>, AuthError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, created_at, last_used_at FROM capture_tokens WHERE user_id = ?1 ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok(CaptureTokenInfo {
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

pub fn delete_capture_token(conn: &Connection, id: &str) -> Result<bool, AuthError> {
    let n = conn.execute("DELETE FROM capture_tokens WHERE id = ?1", params![id])?;
    Ok(n > 0)
}

pub fn delete_capture_token_for_user(
    conn: &Connection,
    user_id: &str,
    id: &str,
) -> Result<bool, AuthError> {
    let n = conn.execute(
        "DELETE FROM capture_tokens WHERE id = ?1 AND user_id = ?2",
        params![id, user_id],
    )?;
    Ok(n > 0)
}
