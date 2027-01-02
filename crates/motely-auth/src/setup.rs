use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use rand::Rng;
use rusqlite::{params, Connection};
use uuid::Uuid;

use crate::family::OWNER_USER_ID;
use crate::passphrase::{hash_passphrase, verify_passphrase};
use crate::AuthError;

const TOKEN_TTL: Duration = Duration::from_secs(15 * 60);
const TOKEN_CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Clone, Default)]
pub struct SetupTokenManager {
    inner: Arc<Mutex<Option<ActiveSetupToken>>>,
}

struct ActiveSetupToken {
    token: String,
    expires_at: Instant,
}

impl SetupTokenManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn current_or_create(&self) -> String {
        let mut guard = self.inner.lock().unwrap();
        let now = Instant::now();
        if let Some(cur) = guard.as_ref() {
            if now < cur.expires_at {
                return cur.token.clone();
            }
        }
        let token = generate_setup_token();
        *guard = Some(ActiveSetupToken {
            token: token.clone(),
            expires_at: now + TOKEN_TTL,
        });
        token
    }

    pub fn verify(&self, candidate: &str) -> bool {
        let guard = self.inner.lock().unwrap();
        let Some(cur) = guard.as_ref() else {
            return false;
        };
        if Instant::now() >= cur.expires_at {
            return false;
        }
        normalize_code(candidate) == normalize_code(&cur.token)
    }

    pub fn consume(&self, candidate: &str) -> bool {
        let mut guard = self.inner.lock().unwrap();
        let valid = match guard.as_ref() {
            Some(cur) if Instant::now() < cur.expires_at => {
                normalize_code(candidate) == normalize_code(&cur.token)
            }
            _ => false,
        };
        if valid {
            *guard = None;
        }
        valid
    }
}

fn generate_setup_token() -> String {
    let mut rng = rand::thread_rng();
    let seg = |rng: &mut rand::rngs::ThreadRng| -> String {
        (0..4)
            .map(|_| {
                let idx = rng.gen_range(0..TOKEN_CHARSET.len());
                TOKEN_CHARSET[idx] as char
            })
            .collect()
    };
    format!("MTLY-{}-{}-{}", seg(&mut rng), seg(&mut rng), seg(&mut rng))
}

fn normalize_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// 生成一组一次性恢复码（格式 XXXX-XXXX），并将 Argon2id 哈希写入 recovery_codes
pub fn generate_and_store_recovery_codes(
    conn: &Connection,
    count: usize,
) -> Result<Vec<String>, AuthError> {
    generate_and_store_recovery_codes_for_user(conn, OWNER_USER_ID, count)
}

pub fn generate_and_store_recovery_codes_for_user(
    conn: &Connection,
    user_id: &str,
    count: usize,
) -> Result<Vec<String>, AuthError> {
    conn.execute("DELETE FROM recovery_codes WHERE user_id = ?1", params![user_id])?;
    let mut rng = rand::thread_rng();
    let mut plain_codes = Vec::with_capacity(count);

    for _ in 0..count {
        let part = |rng: &mut rand::rngs::ThreadRng| -> String {
            (0..4)
                .map(|_| TOKEN_CHARSET[rng.gen_range(0..TOKEN_CHARSET.len())] as char)
                .collect()
        };
        let code = format!("{}-{}", part(&mut rng), part(&mut rng));
        let norm = normalize_code(&code);
        let hash = hash_passphrase(&norm)?;
        conn.execute(
            "INSERT INTO recovery_codes (id, code_hash, used_at, user_id) VALUES (?1, ?2, NULL, ?3)",
            params![Uuid::new_v4().to_string(), hash, user_id],
        )?;
        plain_codes.push(code);
    }
    Ok(plain_codes)
}

/// 核销一个一次性恢复码（成功则写入 used_at，禁止二次使用）
pub fn redeem_recovery_code(conn: &Connection, candidate: &str) -> Result<bool, AuthError> {
    redeem_recovery_code_for_user(conn, OWNER_USER_ID, candidate)
}

pub fn redeem_recovery_code_for_user(
    conn: &Connection,
    user_id: &str,
    candidate: &str,
) -> Result<bool, AuthError> {
    let norm = normalize_code(candidate);
    if norm.len() != 8 {
        return Ok(false);
    }
    let mut stmt = conn.prepare(
        "SELECT id, code_hash FROM recovery_codes WHERE user_id = ?1 AND used_at IS NULL",
    )?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut matched_id: Option<String> = None;
    for row in rows {
        let (id, hash) = row?;
        if verify_passphrase(&norm, &hash).unwrap_or(false) {
            matched_id = Some(id);
            break;
        }
    }
    if let Some(id) = matched_id {
        let now = Utc::now().timestamp_millis();
        conn.execute(
            "UPDATE recovery_codes SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL",
            params![now, id],
        )?;
        return Ok(true);
    }
    Ok(false)
}

pub fn remaining_recovery_codes(conn: &Connection) -> Result<(i64, i64), AuthError> {
    remaining_recovery_codes_for_user(conn, OWNER_USER_ID)
}

pub fn remaining_recovery_codes_for_user(
    conn: &Connection,
    user_id: &str,
) -> Result<(i64, i64), AuthError> {
    let remaining: i64 = conn.query_row(
        "SELECT count(*) FROM recovery_codes WHERE user_id = ?1 AND used_at IS NULL",
        params![user_id],
        |r| r.get(0),
    )?;
    let total: i64 = conn.query_row(
        "SELECT count(*) FROM recovery_codes WHERE user_id = ?1",
        params![user_id],
        |r| r.get(0),
    )?;
    Ok((remaining, total))
}
