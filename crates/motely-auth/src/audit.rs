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
    conn.execute(
        "INSERT INTO audit_log (id, at, event, device_id, ip, ok) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            Uuid::new_v4().to_string(),
            Utc::now().timestamp_millis(),
            event,
            device_id,
            ip,
            i64::from(ok)
        ],
    )?;
    Ok(())
}

pub fn list_audit(conn: &Connection, limit: usize) -> Result<Vec<AuditEntry>, AuthError> {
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
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
