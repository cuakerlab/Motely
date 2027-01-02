pub mod audit;
pub mod capture;
pub mod family;
pub mod mcp;
pub mod pairing;
pub mod passphrase;
pub mod ratelimit;
pub mod session;
pub mod setup;
pub mod totp;
pub mod webauthn;

use rusqlite::Connection;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AuthError {
    #[error("口令处理失败: {0}")]
    Hash(String),

    #[error("TOTP 处理失败: {0}")]
    Totp(String),

    #[error("{0}")]
    InvalidInput(String),

    #[error("数据库错误: {0}")]
    Db(#[from] rusqlite::Error),
}

pub fn is_initialized(conn: &Connection) -> Result<bool, AuthError> {
    let cnt: i64 = conn.query_row("SELECT count(*) FROM auth_config", [], |r| r.get(0))?;
    Ok(cnt > 0)
}

/// 服务器信任根重置：清除登录凭证、会话、恢复码与快捷凭证，保留所有笔记、附件与保险库密文
pub fn reset_auth(conn: &Connection) -> Result<(), AuthError> {
    conn.execute_batch(
        "DELETE FROM sessions;
         DELETE FROM devices;
         DELETE FROM credentials;
         DELETE FROM recovery_codes;
         DELETE FROM family_invites;
         DELETE FROM users WHERE id = 'owner';
         DELETE FROM auth_config;",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use motely_core::MotelyCore;
    use tempfile::tempdir;

    use super::*;

    #[test]
    fn passphrase_generation_and_argon2_verify() {
        let p = passphrase::generate_passphrase();
        assert!(p.split('-').count() >= 5);
        let h = passphrase::hash_passphrase(&p).unwrap();
        assert!(passphrase::verify_passphrase(&p, &h).unwrap());
        assert!(!passphrase::verify_passphrase("wrong-passphrase", &h).unwrap());
    }

    #[test]
    fn session_token_stored_as_hash_and_revokable() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let db = core.db().lock().unwrap();

        let (token, dev_id) = session::create_session(db.conn(), "MacBook", "web", 30).unwrap();
        let info = session::verify_session(db.conn(), &token).unwrap().unwrap();
        assert_eq!(info.device_id, dev_id);
        assert!(session::is_step_up_valid(info.last_step_up_at, 300));

        session::revoke_device(db.conn(), &dev_id).unwrap();
        assert!(session::verify_session(db.conn(), &token).unwrap().is_none());
    }

    #[test]
    fn totp_rfc6238_vector_and_secret_encryption() {
        // RFC 6238 Appendix B SHA-1 test vector: key = "12345678901234567890"
        let secret = b"12345678901234567890";
        let b32 = totp::base32_encode(secret);
        assert_eq!(totp::generate_code(&b32, 59).unwrap(), "287082");
        assert_eq!(totp::generate_code(&b32, 1111111109).unwrap(), "081804");
        assert!(totp::verify_code(&b32, "287 082", 59).unwrap());
        assert!(totp::verify_code(&b32, "287082", 80).unwrap()); // +1 window

        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        let sk = core.storage_key();
        let enc = totp::encrypt_totp_secret(&sk, &b32).unwrap();
        assert!(!enc.contains(&b32));
        let dec = totp::decrypt_totp_secret(&sk, &enc).unwrap();
        assert_eq!(dec, b32);
    }

    #[test]
    fn setup_token_recovery_codes_pairing_and_capture() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        // Setup token
        let mgr = setup::SetupTokenManager::new();
        let tok = mgr.current_or_create();
        assert!(tok.starts_with("MTLY-"));
        assert!(mgr.verify(&tok.to_lowercase()));
        assert!(mgr.consume(&tok));
        assert!(!mgr.verify(&tok));

        // Recovery codes (one-time)
        {
            let db = core.db().lock().unwrap();
            let codes = setup::generate_and_store_recovery_codes(db.conn(), 4).unwrap();
            assert_eq!(codes.len(), 4);
            assert!(setup::redeem_recovery_code(db.conn(), &codes[0]).unwrap());
            assert!(!setup::redeem_recovery_code(db.conn(), &codes[0]).unwrap());
            assert_eq!(setup::remaining_recovery_codes(db.conn()).unwrap(), (3, 4));
        }

        // Pairing
        let pairing = pairing::PairingManager::new();
        let p = pairing.start("iPad", "127.0.0.1");
        assert_eq!(p.emojis.len(), 4);
        assert!(pairing.lookup_by_code(&p.code).is_some());
        assert!(pairing.approve(&p.code, "sess-123".into()).is_some());
        match pairing.poll(&p.pair_id) {
            pairing::PairPollResult::Approved { session_token } => {
                assert_eq!(session_token, "sess-123");
            }
            _ => panic!("expected approved"),
        }
        assert!(matches!(pairing.poll(&p.pair_id), pairing::PairPollResult::Expired));

        // Capture token
        {
            let db = core.db().lock().unwrap();
            let (info, plain) = capture::create_capture_token(db.conn(), "iPhone Shortcut").unwrap();
            assert!(plain.starts_with("mtly_cap_"));
            assert_eq!(capture::verify_capture_token(db.conn(), &plain).unwrap(), Some(info.id.clone()));
            assert!(capture::delete_capture_token(db.conn(), &info.id).unwrap());
            assert!(capture::verify_capture_token(db.conn(), &plain).unwrap().is_none());
        }
    }

    #[test]
    fn rate_limiter_locks_after_five_failures() {
        let rl = ratelimit::LoginRateLimiter::new();
        for _ in 0..4 {
            rl.record_failure("1.2.3.4");
            assert!(rl.check_locked("1.2.3.4").is_none());
        }
        rl.record_failure("1.2.3.4");
        assert!(rl.check_locked("1.2.3.4").is_some());
        rl.record_success("1.2.3.4");
        assert!(rl.check_locked("1.2.3.4").is_none());
    }
}
