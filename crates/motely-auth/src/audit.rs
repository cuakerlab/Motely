use chrono::Utc;
use rusqlite::{params, Connection};
use serde::Serialize;
use uuid::Uuid;

use crate::AuthError;

#[derive(Debug, Clone, Serialize)]
pub struct AuditEntry {
    pub id: String,
    pub at: i64,
    pub event: String,
    pub device_id: Option<String>,
    pub ip: Option<String>,
    pub ok: bool,
}

pub fn record_audit(
    conn: &Connection,
    event: &str,
    device_id: Option<&str>,
    ip: Option<&str>,
    ok: bool,
) -> Result<(), AuthError> {
    record_audit_for_user(conn, None, event, device_id, ip, ok)
}

pub fn record_audit_for_user(
    conn: &Connection,
    user_id: Option<&str>,
    event: &str,
    device_id: Option<&str>,
    ip: Option<&str>,
    ok: bool,
) -> Result<(), AuthError> {
    conn.execute(
        "INSERT INTO audit_log (id, at, event, device_id, ip, ok, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            Uuid::new_v4().to_string(),
            Utc::now().timestamp_millis(),
            event,
            device_id,
            ip,
            i64::from(ok),
            user_id
        ],
    )?;
    Ok(())
}

pub fn list_audit(conn: &Connection, limit: usize) -> Result<Vec<AuditEntry>, AuthError> {
    list_audit_for_user(conn, "owner", true, limit)
}

pub fn list_audit_for_user(
    conn: &Connection,
    user_id: &str,
    is_owner: bool,
    limit: usize,
) -> Result<Vec<AuditEntry>, AuthError> {
    let mut out = Vec::new();
    if is_owner {
        let mut stmt = conn.prepare(
            "SELECT id, at, event, device_id, ip, ok FROM audit_log ORDER BY at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |r| {
            Ok(AuditEntry {
                id: r.get(0)?,
                at: r.get(1)?,
                event: r.get(2)?,
                device_id: r.get(3)?,
                ip: r.get(4)?,
                ok: r.get::<_, i64>(5)? != 0,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
    } else {
        let mut stmt = conn.prepare(
            "SELECT a.id, a.at, a.event, a.device_id, a.ip, a.ok
             FROM audit_log a
             LEFT JOIN devices d ON d.id = a.device_id
             WHERE a.user_id = ?1 OR (a.user_id IS NULL AND d.user_id = ?1)
             ORDER BY a.at DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![user_id, limit as i64], |r| {
            Ok(AuditEntry {
                id: r.get(0)?,
                at: r.get(1)?,
                event: r.get(2)?,
                device_id: r.get(3)?,
                ip: r.get(4)?,
                ok: r.get::<_, i64>(5)? != 0,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
    }
    Ok(out)
}
