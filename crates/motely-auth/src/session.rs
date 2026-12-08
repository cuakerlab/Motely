use chrono::Utc;
use rand::RngCore;
use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::family::OWNER_USER_ID;
use crate::AuthError;

/// last_seen_at 的最小写入间隔（毫秒）。
/// 每请求写一次会持续推高 WAL 并触发 checkpoint，写放大明显。
const LAST_SEEN_WRITE_INTERVAL_MS: i64 = 60_000;

#[derive(Debug, Clone)]
pub struct SessionInfo {
    pub device_id: String,
    pub user_id: String,
    pub role: String,
    pub expires_at: i64,
    pub last_step_up_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub created_at: i64,
    pub last_seen_at: i64,
}

pub fn hash_token(token: &str) -> String {
    let mut h = Sha256::new();
    h.update(token.as_bytes());
    hex::encode(h.finalize())
}

/// 生成 32 字节随机 Session Token，仅把 SHA-256 哈希写入 sessions 表（默认归属 owner）
pub fn create_session(
    conn: &Connection,
    device_name: &str,
    device_kind: &str,
    ttl_days: i64,
) -> Result<(String, String), AuthError> {
    create_session_for_user(conn, OWNER_USER_ID, device_name, device_kind, ttl_days)
}

/// 为指定用户生成设备记录与 32 字节随机 Session Token
pub fn create_session_for_user(
    conn: &Connection,
    user_id: &str,
    device_name: &str,
    device_kind: &str,
    ttl_days: i64,
) -> Result<(String, String), AuthError> {
    let now = Utc::now().timestamp_millis();
    let device_id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO devices (id, name, kind, created_at, last_seen_at, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![&device_id, device_name, device_kind, now, now, user_id],
    )?;

    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    let token = hex::encode(raw);
    let id_hash = hash_token(&token);
    let expires_at = now + ttl_days * 86_400_000;

    conn.execute(
        "INSERT INTO sessions (id_hash, device_id, expires_at, last_step_up_at) VALUES (?1, ?2, ?3, ?4)",
        params![&id_hash, &device_id, expires_at, now],
    )?;

    Ok((token, device_id))
}

pub fn verify_session(conn: &Connection, token: &str) -> Result<Option<SessionInfo>, AuthError> {
    let now = Utc::now().timestamp_millis();
    let id_hash = hash_token(token);
    let res = conn.query_row(
        "SELECT s.device_id, s.expires_at, s.last_step_up_at,
                COALESCE(d.user_id, 'owner'), COALESCE(u.role, 'owner')
         FROM sessions s
         JOIN devices d ON d.id = s.device_id
         LEFT JOIN users u ON u.id = d.user_id
         WHERE s.id_hash = ?1
           AND s.expires_at > ?2
           AND d.revoked_at IS NULL
           AND (u.id IS NULL OR u.status = 'active')",
        params![&id_hash, now],
        |r| {
            Ok(SessionInfo {
                device_id: r.get(0)?,
                expires_at: r.get(1)?,
                last_step_up_at: r.get(2)?,
                user_id: r.get(3)?,
                role: r.get(4)?,
            })
        },
    );
    match res {
        Ok(info) => {
            // 每个请求都写一次 last_seen_at 会让 WAL 持续膨胀并触发 checkpoint，
            // 在跨洋链路上表现为偶发的长阻塞。这里节流到一分钟一次：
            // last_seen_at 只是「设备最近在线」的粗略时间戳，精度要求很低。
            let _ = conn.execute(
                "UPDATE devices SET last_seen_at = ?1
                 WHERE id = ?2 AND (last_seen_at IS NULL OR last_seen_at < ?3)",
                params![now, &info.device_id, now - LAST_SEEN_WRITE_INTERVAL_MS],
            );
            Ok(Some(info))
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn refresh_step_up(conn: &Connection, token: &str) -> Result<(), AuthError> {
    let now = Utc::now().timestamp_millis();
    let id_hash = hash_token(token);
    conn.execute(
        "UPDATE sessions SET last_step_up_at = ?1 WHERE id_hash = ?2",
        params![now, id_hash],
    )?;
    Ok(())
}

pub fn is_step_up_valid(last_step_up_at: i64, window_secs: i64) -> bool {
    let now = Utc::now().timestamp_millis();
    now - last_step_up_at <= window_secs * 1000
}

pub fn delete_session(conn: &Connection, token: &str) -> Result<(), AuthError> {
    let id_hash = hash_token(token);
    conn.execute("DELETE FROM sessions WHERE id_hash = ?1", params![id_hash])?;
    Ok(())
}

pub fn list_devices(conn: &Connection) -> Result<Vec<DeviceInfo>, AuthError> {
    list_devices_for_user(conn, OWNER_USER_ID)
}

pub fn list_devices_for_user(conn: &Connection, user_id: &str) -> Result<Vec<DeviceInfo>, AuthError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, kind, created_at, last_seen_at
         FROM devices WHERE revoked_at IS NULL AND user_id = ?1 ORDER BY last_seen_at DESC",
    )?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok(DeviceInfo {
            id: r.get(0)?,
            name: r.get(1)?,
            kind: r.get(2)?,
            created_at: r.get(3)?,
            last_seen_at: r.get(4)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn revoke_device(conn: &Connection, device_id: &str) -> Result<(), AuthError> {
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE devices SET revoked_at = ?1 WHERE id = ?2",
        params![now, device_id],
    )?;
    conn.execute("DELETE FROM sessions WHERE device_id = ?1", params![device_id])?;
    Ok(())
}

pub fn revoke_device_for_user(
    conn: &Connection,
    user_id: &str,
    is_owner: bool,
    device_id: &str,
) -> Result<bool, AuthError> {
    let now = Utc::now().timestamp_millis();
    let affected = if is_owner {
        conn.execute(
            "UPDATE devices SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
            params![now, device_id],
        )?
    } else {
        conn.execute(
            "UPDATE devices SET revoked_at = ?1 WHERE id = ?2 AND user_id = ?3 AND revoked_at IS NULL",
            params![now, device_id, user_id],
        )?
    };
    if affected > 0 {
        conn.execute("DELETE FROM sessions WHERE device_id = ?1", params![device_id])?;
    }
    Ok(affected > 0)
}
