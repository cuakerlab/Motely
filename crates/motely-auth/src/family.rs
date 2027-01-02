use chrono::Utc;
use rand::RngCore;
use rusqlite::{params, Connection};
use serde::Serialize;
use uuid::Uuid;

use crate::session::hash_token;
use crate::AuthError;

pub const OWNER_USER_ID: &str = "owner";
const INVITE_CODE_BYTES: usize = 16;

#[derive(Debug, Clone)]
pub struct UserRecord {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub role: String,
    pub passphrase_hash: String,
    pub totp_secret_enc: Option<String>,
    pub totp_enabled: bool,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicUserInfo {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub role: String,
    pub totp_enabled: bool,
    pub status: String,
    pub created_at: i64,
}

impl From<&UserRecord> for PublicUserInfo {
    fn from(u: &UserRecord) -> Self {
        Self {
            id: u.id.clone(),
            username: u.username.clone(),
            display_name: u.display_name.clone(),
            avatar_color: u.avatar_color.clone(),
            role: u.role.clone(),
            totp_enabled: u.totp_enabled,
            status: u.status.clone(),
            created_at: u.created_at,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FamilyConfig {
    pub enabled: bool,
    pub family_name: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FamilyInviteRecord {
    pub id: String,
    pub display_hint: String,
    pub created_by: String,
    pub expires_at: i64,
    pub used_by: Option<String>,
    pub used_at: Option<i64>,
    pub created_at: i64,
}

fn user_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<UserRecord> {
    Ok(UserRecord {
        id: r.get(0)?,
        username: r.get(1)?,
        display_name: r.get(2)?,
        avatar_color: r.get(3)?,
        role: r.get(4)?,
        passphrase_hash: r.get(5)?,
        totp_secret_enc: r.get(6)?,
        totp_enabled: r.get::<_, i64>(7)? != 0,
        status: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
    })
}

pub fn validate_username(raw: &str) -> Result<String, AuthError> {
    let u = raw.trim().to_ascii_lowercase();
    if u.len() < 2 || u.len() > 32 {
        return Err(AuthError::InvalidInput(
            "成员账号名长度需在 2~32 个字符之间".into(),
        ));
    }
    if !u
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    {
        return Err(AuthError::InvalidInput(
            "成员账号名仅支持英文字母、数字、下划线或连字符".into(),
        ));
    }
    Ok(u)
}

pub fn validate_avatar_color(raw: &str) -> String {
    let c = raw.trim();
    if c.len() == 7
        && c.starts_with('#')
        && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        c.to_ascii_lowercase()
    } else {
        "#f43d3f".to_string()
    }
}

pub fn get_family_config(conn: &Connection) -> Result<FamilyConfig, AuthError> {
    let row = conn.query_row(
        "SELECT enabled, family_name, updated_at FROM family_config WHERE id = 1",
        [],
        |r| {
            Ok(FamilyConfig {
                enabled: r.get::<_, i64>(0)? != 0,
                family_name: r.get(1)?,
                updated_at: r.get(2)?,
            })
        },
    );
    match row {
        Ok(cfg) => Ok(cfg),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(FamilyConfig {
            enabled: false,
            family_name: "协作空间".to_string(),
            updated_at: 0,
        }),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn update_family_config(
    conn: &Connection,
    enabled: Option<bool>,
    family_name: Option<&str>,
) -> Result<FamilyConfig, AuthError> {
    let cur = get_family_config(conn)?;
    let next_enabled = enabled.unwrap_or(cur.enabled);
    let next_name = family_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(40).collect::<String>())
        .unwrap_or(cur.family_name);
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO family_config (id, enabled, family_name, updated_at)
         VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET enabled = ?1, family_name = ?2, updated_at = ?3",
        params![i64::from(next_enabled), &next_name, now],
    )?;
    get_family_config(conn)
}

pub fn ensure_owner_user(
    conn: &Connection,
    passphrase_hash: &str,
    totp_secret_enc: Option<&str>,
    totp_enabled: bool,
) -> Result<(), AuthError> {
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO users (id, username, display_name, avatar_color, role, passphrase_hash, totp_secret_enc, totp_enabled, status, created_at, updated_at)
         VALUES ('owner', 'owner', '主人', '#f43d3f', 'owner', ?1, ?2, ?3, 'active', ?4, ?4)
         ON CONFLICT(id) DO UPDATE SET
           passphrase_hash = excluded.passphrase_hash,
           totp_secret_enc = excluded.totp_secret_enc,
           totp_enabled = excluded.totp_enabled,
           status = 'active',
           updated_at = excluded.updated_at",
        params![passphrase_hash, totp_secret_enc, i64::from(totp_enabled), now],
    )?;
    Ok(())
}

pub fn count_active_users(conn: &Connection) -> Result<i64, AuthError> {
    let cnt: i64 = conn.query_row(
        "SELECT count(*) FROM users WHERE status = 'active'",
        [],
        |r| r.get(0),
    )?;
    Ok(cnt)
}

pub fn list_users(conn: &Connection) -> Result<Vec<PublicUserInfo>, AuthError> {
    let mut stmt = conn.prepare(
        "SELECT id, username, display_name, avatar_color, role, passphrase_hash, totp_secret_enc, totp_enabled, status, created_at, updated_at
         FROM users
         ORDER BY CASE WHEN id = 'owner' THEN 0 ELSE 1 END, created_at ASC",
    )?;
    let rows = stmt.query_map([], user_from_row)?;
    let mut out = Vec::new();
    for r in rows {
        let u = r?;
        out.push(PublicUserInfo::from(&u));
    }
    Ok(out)
}

pub fn get_user_by_id(conn: &Connection, id: &str) -> Result<Option<UserRecord>, AuthError> {
    let res = conn.query_row(
        "SELECT id, username, display_name, avatar_color, role, passphrase_hash, totp_secret_enc, totp_enabled, status, created_at, updated_at
         FROM users WHERE id = ?1",
        params![id],
        user_from_row,
    );
    match res {
        Ok(u) => Ok(Some(u)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn find_user_for_login(
    conn: &Connection,
    username: Option<&str>,
) -> Result<Option<UserRecord>, AuthError> {
    let trimmed = username.map(str::trim).filter(|s| !s.is_empty());
    if let Some(name) = trimmed {
        let res = conn.query_row(
            "SELECT id, username, display_name, avatar_color, role, passphrase_hash, totp_secret_enc, totp_enabled, status, created_at, updated_at
             FROM users WHERE LOWER(username) = LOWER(?1)",
            params![name],
            user_from_row,
        );
        return match res {
            Ok(u) => {
                if u.status != "active" {
                    return Err(AuthError::InvalidInput("该成员账号已被房主停用".into()));
                }
                Ok(Some(u))
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(AuthError::Db(e)),
        };
    }

    let active_cnt = count_active_users(conn)?;
    if active_cnt > 1 {
        return Err(AuthError::InvalidInput(
            "当前已加入多位协作成员，请先选择或输入您的账号名".into(),
        ));
    }
    match get_user_by_id(conn, OWNER_USER_ID)? {
        Some(u) if u.status == "active" => Ok(Some(u)),
        _ => Ok(None),
    }
}

pub fn update_user_passphrase(
    conn: &Connection,
    user_id: &str,
    passphrase_hash: &str,
) -> Result<(), AuthError> {
    let now = Utc::now().timestamp_millis();
    let updated = conn.execute(
        "UPDATE users SET passphrase_hash = ?1, updated_at = ?2 WHERE id = ?3",
        params![passphrase_hash, now, user_id],
    )?;
    if updated == 0 {
        return Err(AuthError::InvalidInput("目标成员不存在".into()));
    }
    if user_id == OWNER_USER_ID {
        conn.execute(
            "UPDATE auth_config SET passphrase_hash = ?1, updated_at = ?2 WHERE id = 1",
            params![passphrase_hash, now],
        )?;
    }
    Ok(())
}

pub fn update_user_totp(
    conn: &Connection,
    user_id: &str,
    totp_secret_enc: Option<&str>,
    totp_enabled: bool,
) -> Result<(), AuthError> {
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE users SET totp_secret_enc = ?1, totp_enabled = ?2, updated_at = ?3 WHERE id = ?4",
        params![totp_secret_enc, i64::from(totp_enabled), now, user_id],
    )?;
    if user_id == OWNER_USER_ID {
        conn.execute(
            "UPDATE auth_config SET totp_secret_enc = ?1, totp_enabled = ?2, updated_at = ?3 WHERE id = 1",
            params![totp_secret_enc, i64::from(totp_enabled), now],
        )?;
    }
    Ok(())
}

pub fn update_user_profile(
    conn: &Connection,
    user_id: &str,
    display_name: Option<&str>,
    avatar_color: Option<&str>,
) -> Result<PublicUserInfo, AuthError> {
    let existing = get_user_by_id(conn, user_id)?
        .ok_or_else(|| AuthError::InvalidInput("用户不存在".into()))?;
    let next_name = display_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(32).collect::<String>())
        .unwrap_or(existing.display_name);
    let next_color = avatar_color
        .map(validate_avatar_color)
        .unwrap_or(existing.avatar_color);
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE users SET display_name = ?1, avatar_color = ?2, updated_at = ?3 WHERE id = ?4",
        params![&next_name, &next_color, now, user_id],
    )?;
    let updated = get_user_by_id(conn, user_id)?.unwrap();
    Ok(PublicUserInfo::from(&updated))
}

pub fn set_user_status(
    conn: &Connection,
    user_id: &str,
    status: &str,
) -> Result<PublicUserInfo, AuthError> {
    if user_id == OWNER_USER_ID {
        return Err(AuthError::InvalidInput("不能停用房主主账号".into()));
    }
    if status != "active" && status != "disabled" {
        return Err(AuthError::InvalidInput("状态必须为 active 或 disabled".into()));
    }
    let now = Utc::now().timestamp_millis();
    let changed = conn.execute(
        "UPDATE users SET status = ?1, updated_at = ?2 WHERE id = ?3",
        params![status, now, user_id],
    )?;
    if changed == 0 {
        return Err(AuthError::InvalidInput("成员不存在".into()));
    }
    if status == "disabled" {
        // 立即吊销该成员名下所有设备与会话，实现即时踢出
        conn.execute(
            "DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?1)",
            params![user_id],
        )?;
        conn.execute(
            "UPDATE devices SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
            params![now, user_id],
        )?;
    }
    let u = get_user_by_id(conn, user_id)?.unwrap();
    Ok(PublicUserInfo::from(&u))
}

pub fn create_family_invite(
    conn: &Connection,
    owner_id: &str,
    display_hint: &str,
    ttl_hours: i64,
) -> Result<(FamilyInviteRecord, String), AuthError> {
    let now = Utc::now().timestamp_millis();
    let id = Uuid::new_v4().to_string();
    let mut raw = [0u8; INVITE_CODE_BYTES];
    rand::thread_rng().fill_bytes(&mut raw);
    let plain_code = format!("mtly_fam_{}", hex::encode(raw));
    let code_hash = hash_token(&plain_code);
    let clamped_hours = ttl_hours.clamp(1, 24 * 30);
    let expires_at = now + clamped_hours * 3600 * 1000;
    let hint: String = display_hint.trim().chars().take(48).collect();

    conn.execute(
        "INSERT INTO family_invites (id, code_hash, display_hint, created_by, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![&id, &code_hash, &hint, owner_id, expires_at, now],
    )?;

    Ok((
        FamilyInviteRecord {
            id,
            display_hint: hint,
            created_by: owner_id.to_string(),
            expires_at,
            used_by: None,
            used_at: None,
            created_at: now,
        },
        plain_code,
    ))
}

pub fn list_family_invites(conn: &Connection) -> Result<Vec<FamilyInviteRecord>, AuthError> {
    let now = Utc::now().timestamp_millis();
    let mut stmt = conn.prepare(
        "SELECT id, display_hint, created_by, expires_at, used_by, used_at, created_at
         FROM family_invites
         WHERE revoked_at IS NULL AND used_at IS NULL AND expires_at > ?1
         ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![now], |r| {
        Ok(FamilyInviteRecord {
            id: r.get(0)?,
            display_hint: r.get(1)?,
            created_by: r.get(2)?,
            expires_at: r.get(3)?,
            used_by: r.get(4)?,
            used_at: r.get(5)?,
            created_at: r.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn revoke_family_invite(conn: &Connection, id: &str) -> Result<bool, AuthError> {
    let now = Utc::now().timestamp_millis();
    let n = conn.execute(
        "UPDATE family_invites SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
        params![now, id],
    )?;
    Ok(n > 0)
}

pub fn lookup_valid_invite(
    conn: &Connection,
    code: &str,
) -> Result<Option<FamilyInviteRecord>, AuthError> {
    let clean = code.trim();
    if clean.is_empty() || clean.len() > 128 {
        return Ok(None);
    }
    let hash = hash_token(clean);
    let now = Utc::now().timestamp_millis();
    let row = conn.query_row(
        "SELECT id, display_hint, created_by, expires_at, used_by, used_at, created_at
         FROM family_invites
         WHERE code_hash = ?1 AND revoked_at IS NULL AND used_at IS NULL AND expires_at > ?2",
        params![hash, now],
        |r| {
            Ok(FamilyInviteRecord {
                id: r.get(0)?,
                display_hint: r.get(1)?,
                created_by: r.get(2)?,
                expires_at: r.get(3)?,
                used_by: r.get(4)?,
                used_at: r.get(5)?,
                created_at: r.get(6)?,
            })
        },
    );
    match row {
        Ok(rec) => Ok(Some(rec)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(AuthError::Db(e)),
    }
}

pub fn accept_family_invite(
    conn: &Connection,
    code: &str,
    username: &str,
    display_name: &str,
    avatar_color: Option<&str>,
    passphrase_hash: &str,
) -> Result<PublicUserInfo, AuthError> {
    let cfg = get_family_config(conn)?;
    if !cfg.enabled {
        return Err(AuthError::InvalidInput("协作空间尚未开启".into()));
    }
    let clean_username = validate_username(username)?;
    let clean_display = display_name.trim();
    let final_display: String = if clean_display.is_empty() {
        clean_username.clone()
    } else {
        clean_display.chars().take(32).collect()
    };
    let final_color = avatar_color
        .map(validate_avatar_color)
        .unwrap_or_else(|| "#3d9a6a".to_string());

    let invite = lookup_valid_invite(conn, code)?
        .ok_or_else(|| AuthError::InvalidInput("邀请链接无效、已过期或已被使用".into()))?;

    let dup: i64 = conn.query_row(
        "SELECT count(*) FROM users WHERE LOWER(username) = LOWER(?1)",
        params![&clean_username],
        |r| r.get(0),
    )?;
    if dup > 0 {
        return Err(AuthError::InvalidInput(format!(
            "成员账号名「{clean_username}」已被占用，请换一个"
        )));
    }

    let now = Utc::now().timestamp_millis();
    let user_id = Uuid::new_v4().to_string();

    conn.execute_batch("SAVEPOINT accept_family_invite")?;
    let res = (|| -> Result<PublicUserInfo, AuthError> {
        conn.execute(
            "INSERT INTO users (id, username, display_name, avatar_color, role, passphrase_hash, totp_enabled, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'member', ?5, 0, 'active', ?6, ?6)",
            params![
                &user_id,
                &clean_username,
                &final_display,
                &final_color,
                passphrase_hash,
                now
            ],
        )?;
        let claimed = conn.execute(
            "UPDATE family_invites
             SET used_by = ?1, used_at = ?2
             WHERE id = ?3 AND revoked_at IS NULL AND used_at IS NULL AND expires_at > ?2",
            params![&user_id, now, &invite.id],
        )?;
        if claimed != 1 {
            return Err(AuthError::InvalidInput("邀请码已被其他设备使用".into()));
        }
        let u = get_user_by_id(conn, &user_id)?.unwrap();
        Ok(PublicUserInfo::from(&u))
    })();

    match res {
        Ok(user) => {
            conn.execute_batch("RELEASE SAVEPOINT accept_family_invite")?;
            Ok(user)
        }
        Err(e) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT accept_family_invite; RELEASE SAVEPOINT accept_family_invite",
            );
            Err(e)
        }
    }
}
