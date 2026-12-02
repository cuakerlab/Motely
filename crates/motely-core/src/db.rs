use std::path::Path;

use rusqlite::{params, Connection};

use crate::crypto::StorageKey;
use crate::model::{CoreError, CoreResult};

pub struct Database {
    conn: Connection,
}

impl Database {
    /// 打开或创建 SQLCipher 加密数据库并立即验证密钥与建表迁移
    pub fn open(path: &Path, key: &StorageKey) -> CoreResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;

        // PRAGMA key 必须是连接后的第一条语句，随后立即读取以验证密钥正确性
        conn.pragma_update(None, "key", format!("x'{}'", key.to_hex()))?;
        let _: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get(0))
            .map_err(|e| CoreError::Crypto(format!("SQLCipher 解密数据库失败（密钥可能错误）: {e}")))?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )?;

        let db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }

    fn migrate(&self) -> CoreResult<()> {
        self.conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS notebooks (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sort INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY,
                notebook_id TEXT NOT NULL REFERENCES notebooks(id),
                title TEXT NOT NULL,
                body_md TEXT NOT NULL,
                is_locked INTEGER NOT NULL DEFAULT 0,
                enc_nonce TEXT,
                pinned INTEGER NOT NULL DEFAULT 0,
                version INTEGER NOT NULL DEFAULT 1,
                sync_seq INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_notes_nb ON notes(notebook_id, deleted_at, updated_at DESC);

            CREATE TABLE IF NOT EXISTS note_revisions (
                id TEXT PRIMARY KEY,
                note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                body_md TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS note_tags (
                note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                tag TEXT NOT NULL,
                PRIMARY KEY (note_id, tag)
            );
            CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag);

            CREATE TABLE IF NOT EXISTS attachments (
                sha256 TEXT PRIMARY KEY,
                orig_name TEXT NOT NULL,
                mime TEXT NOT NULL,
                is_image INTEGER NOT NULL DEFAULT 0,
                e2ee INTEGER NOT NULL DEFAULT 0,
                enc_nonce TEXT,
                size INTEGER NOT NULL,
                w INTEGER,
                h INTEGER,
                orphan_since INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS note_attachments (
                note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                sha256 TEXT NOT NULL REFERENCES attachments(sha256),
                PRIMARY KEY (note_id, sha256)
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
                note_id UNINDEXED,
                line_no UNINDEXED,
                title,
                heading,
                content,
                tokenize = 'unicode61'
            );

            CREATE TABLE IF NOT EXISTS auth_config (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                passphrase_hash TEXT NOT NULL,
                totp_secret_enc TEXT,
                totp_enabled INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS credentials (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                public_key BLOB NOT NULL,
                sign_count INTEGER NOT NULL DEFAULT 0,
                transports TEXT,
                prf_enabled INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS devices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                device_pubkey BLOB,
                created_at INTEGER NOT NULL,
                last_seen_at INTEGER NOT NULL,
                revoked_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id_hash TEXT PRIMARY KEY,
                device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL,
                last_step_up_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS recovery_codes (
                id TEXT PRIMARY KEY,
                code_hash TEXT NOT NULL,
                used_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS capture_tokens (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                token_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS audit_log (
                id TEXT PRIMARY KEY,
                at INTEGER NOT NULL,
                event TEXT NOT NULL,
                device_id TEXT,
                ip TEXT,
                ok INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS vault_wrapped_keys (
                id TEXT PRIMARY KEY,
                method TEXT NOT NULL,
                credential_id TEXT,
                kdf_params TEXT,
                salt BLOB,
                wrapped_key BLOB NOT NULL
            );

            CREATE TABLE IF NOT EXISTS vault_items (
                id TEXT PRIMARY KEY,
                ciphertext BLOB NOT NULL,
                nonce BLOB NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                sync_seq INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS vault_revisions (
                id TEXT PRIMARY KEY,
                item_id TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
                ciphertext BLOB NOT NULL,
                nonce BLOB NOT NULL,
                version INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );
            ",
        )?;

        // 默认笔记本（幂等写入）
        let defaults = [
            ("inbox", "收件箱", 0i64),
            ("work", "工作", 1),
            ("life", "生活", 2),
            ("read", "阅读", 3),
        ];
        for (id, name, sort) in defaults {
            self.conn.execute(
                "INSERT OR IGNORE INTO notebooks (id, name, sort) VALUES (?1, ?2, ?3)",
                params![id, name, sort],
            )?;
        }
        Ok(())
    }
}
