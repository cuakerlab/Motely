use std::path::Path;

use chrono::Utc;
use rusqlite::{params, Connection};

use crate::crypto::StorageKey;
use crate::model::{CoreError, CoreResult};

fn ensure_column(conn: &Connection, table: &str, col: &str, col_def: &str) -> CoreResult<()> {
    let mut exists = false;
    {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
        for c in cols.flatten() {
            if c == col {
                exists = true;
                break;
            }
        }
    }
    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {col} {col_def}"),
            [],
        )?;
    }
    Ok(())
}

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

    /// 内部占位连接（仅用于在热替换磁盘数据库文件前安全释放旧文件句柄）
    pub(crate) fn open_in_memory_placeholder() -> CoreResult<Self> {
        let conn = Connection::open_in_memory()?;
        Ok(Self { conn })
    }

    /// 校验快照数据库是否可用目标密钥解密、完整性为 ok 且具备 Motely 核心表结构
    pub fn verify_snapshot(path: &Path, key: &StorageKey) -> CoreResult<(i64, i64, i64, i64)> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "key", format!("x'{}'", key.to_hex()))?;
        let _: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get(0))
            .map_err(|e| {
                CoreError::Crypto(format!(
                    "SQLCipher 解密备份失败（若为跨服务器恢复，请填写原服务器的 storage.key）: {e}"
                ))
            })?;

        let integrity: String =
            conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if !integrity.eq_ignore_ascii_case("ok") {
            return Err(CoreError::InvalidInput(format!(
                "备份数据库完整性校验失败: {integrity}"
            )));
        }

        for tbl in ["notebooks", "notes", "attachments", "auth_config", "vault_items"] {
            let exists: i64 = conn.query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![tbl],
                |r| r.get(0),
            )?;
            if exists == 0 {
                return Err(CoreError::InvalidInput(format!(
                    "备份数据库缺少核心表 {tbl}，不是有效的 Motely 快照"
                )));
            }
        }

        let notes_count: i64 = conn.query_row(
            "SELECT count(*) FROM notes WHERE deleted_at IS NULL AND is_locked = 0",
            [],
            |r| r.get(0),
        )?;
        let locked_notes_count: i64 = conn.query_row(
            "SELECT count(*) FROM notes WHERE deleted_at IS NULL AND is_locked = 1",
            [],
            |r| r.get(0),
        )?;
        let vault_items_count: i64 = conn.query_row(
            "SELECT count(*) FROM vault_items WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let attachments_count: i64 =
            conn.query_row("SELECT count(*) FROM attachments", [], |r| r.get(0))?;

        Ok((
            notes_count,
            locked_notes_count,
            vault_items_count,
            attachments_count,
        ))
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

            -- 按用户保存的笔记本显示名：默认笔记本的 id 与默认名是全局的，
            -- 改名只改变自己侧边栏看到的称呼，不影响家庭其他成员
            CREATE TABLE IF NOT EXISTS notebook_names (
                user_id TEXT NOT NULL,
                notebook_id TEXT NOT NULL,
                name TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, notebook_id)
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

            -- 笔记本内的二级分组：笔记归属某个笔记本下的一个分组，
            -- group_id 为 NULL 表示「未分组」（历史数据迁移后即处于此状态）
            CREATE TABLE IF NOT EXISTS note_groups (
                id TEXT PRIMARY KEY,
                notebook_id TEXT NOT NULL REFERENCES notebooks(id),
                name TEXT NOT NULL,
                sort INTEGER NOT NULL DEFAULT 0,
                collapsed INTEGER NOT NULL DEFAULT 0,
                sync_seq INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_note_groups_nb ON note_groups(notebook_id, deleted_at, sort ASC);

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

            CREATE TABLE IF NOT EXISTS mcp_tokens (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                token_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS mcp_note_grants (
                id TEXT PRIMARY KEY,
                note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                source TEXT NOT NULL,
                mcp_token_id TEXT REFERENCES mcp_tokens(id) ON DELETE CASCADE,
                grant_hash TEXT,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER,
                revoked_at INTEGER,
                expires_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_mcp_grants_note ON mcp_note_grants(note_id, revoked_at);
            CREATE INDEX IF NOT EXISTS idx_mcp_grants_hash ON mcp_note_grants(grant_hash);

            CREATE TABLE IF NOT EXISTS note_shares (
                id TEXT PRIMARY KEY,
                note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                token TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL,
                expires_at INTEGER,
                revoked_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_note_shares_note ON note_shares(note_id, revoked_at);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_note_shares_token ON note_shares(token);

            CREATE TABLE IF NOT EXISTS drop_files (
                id TEXT PRIMARY KEY,
                orig_name TEXT NOT NULL,
                mime TEXT NOT NULL,
                is_image INTEGER NOT NULL DEFAULT 0,
                size INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                source_device TEXT NOT NULL DEFAULT '',
                pinned INTEGER NOT NULL DEFAULT 0,
                expires_at INTEGER,
                download_count INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_drop_files_created ON drop_files(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_drop_files_expires ON drop_files(pinned, expires_at);

            CREATE TABLE IF NOT EXISTS drop_shares (
                id TEXT PRIMARY KEY,
                file_id TEXT NOT NULL REFERENCES drop_files(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL UNIQUE,
                max_downloads INTEGER,
                download_count INTEGER NOT NULL DEFAULT 0,
                expires_at INTEGER,
                created_at INTEGER NOT NULL,
                revoked_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_drop_shares_file ON drop_shares(file_id, revoked_at);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_drop_shares_hash ON drop_shares(token_hash);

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

            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                avatar_color TEXT NOT NULL DEFAULT '#f43d3f',
                role TEXT NOT NULL DEFAULT 'member',
                passphrase_hash TEXT NOT NULL,
                totp_secret_enc TEXT,
                totp_enabled INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'active',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS family_config (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                enabled INTEGER NOT NULL DEFAULT 0,
                family_name TEXT NOT NULL DEFAULT '协作空间',
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS family_invites (
                id TEXT PRIMARY KEY,
                code_hash TEXT NOT NULL UNIQUE,
                display_hint TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL,
                used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
                used_at INTEGER,
                revoked_at INTEGER,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_family_invites_hash ON family_invites(code_hash);

            CREATE TABLE IF NOT EXISTS attachment_owners (
                sha256 TEXT NOT NULL REFERENCES attachments(sha256) ON DELETE CASCADE,
                user_id TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (sha256, user_id)
            );
            CREATE INDEX IF NOT EXISTS idx_attachment_owners_user ON attachment_owners(user_id, sha256);
            ",
        )?;

        // 幂等补齐家庭版所需扩展字段（兼容所有存量个人版 SQLCipher 数据库）
        ensure_column(&self.conn, "mcp_note_grants", "expires_at", "INTEGER")?;
        ensure_column(&self.conn, "notebooks", "scope", "TEXT NOT NULL DEFAULT 'personal'")?;
        // 自建笔记本的归属；NULL 表示内置的默认笔记本（所有人可见）
        ensure_column(&self.conn, "notebooks", "owner_id", "TEXT")?;
        // 笔记本删除用软删：硬删会让分组无法留墓碑，增量同步的下游就清不掉旧分组
        ensure_column(&self.conn, "notebooks", "deleted_at", "INTEGER")?;
        ensure_column(&self.conn, "notes", "owner_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "notes", "visibility", "TEXT NOT NULL DEFAULT 'private'")?;
        ensure_column(&self.conn, "notes", "last_editor_id", "TEXT")?;
        // 笔记二级分组：可空，NULL 即「未分组」。存量笔记不回填，直接归入未分组
        ensure_column(&self.conn, "notes", "group_id", "TEXT")?;
        // 私密笔记标题线索：上锁后标题统一为占位符，列表里无法区分彼此。
        // 这里只存用户显式授权保留的短线索（截断后的标题），正文仍只有密文
        ensure_column(&self.conn, "notes", "title_hint", "TEXT")?;
        ensure_column(&self.conn, "note_revisions", "editor_id", "TEXT")?;
        ensure_column(&self.conn, "devices", "user_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "recovery_codes", "user_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "capture_tokens", "user_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "mcp_tokens", "user_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "drop_files", "owner_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "drop_files", "visibility", "TEXT NOT NULL DEFAULT 'private'")?;
        ensure_column(&self.conn, "vault_wrapped_keys", "user_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "vault_items", "user_id", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "audit_log", "user_id", "TEXT")?;
        ensure_column(&self.conn, "note_shares", "created_by", "TEXT NOT NULL DEFAULT 'owner'")?;
        ensure_column(&self.conn, "drop_shares", "created_by", "TEXT NOT NULL DEFAULT 'owner'")?;

        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_notes_owner_vis ON notes(owner_id, visibility, deleted_at, updated_at DESC);
             CREATE INDEX IF NOT EXISTS idx_vault_items_user ON vault_items(user_id, deleted_at, updated_at DESC);
             CREATE INDEX IF NOT EXISTS idx_drop_files_owner_vis ON drop_files(owner_id, visibility, created_at DESC);
             CREATE INDEX IF NOT EXISTS idx_notes_group ON notes(group_id, deleted_at, updated_at DESC);
             CREATE INDEX IF NOT EXISTS idx_note_groups_nb_vis ON note_groups(notebook_id, deleted_at);",
        )?;

        // 默认笔记本（幂等写入）
        let defaults = [
            ("inbox", "收件箱", 0i64, "personal"),
            ("work", "工作", 1, "personal"),
            ("life", "生活", 2, "personal"),
            ("read", "阅读", 3, "personal"),
            ("family", "共享空间", 90, "family"),
        ];
        for (id, name, sort, scope) in defaults {
            self.conn.execute(
                "INSERT OR IGNORE INTO notebooks (id, name, sort, scope) VALUES (?1, ?2, ?3, ?4)",
                params![id, name, sort, scope],
            )?;
        }
        self.conn.execute(
            "UPDATE notebooks SET scope = 'family' WHERE id = 'family'",
            [],
        )?;

        // 初始化家庭配置（默认关闭，保持个人版体验 100% 一致）
        let now = Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT OR IGNORE INTO family_config (id, enabled, family_name, updated_at) VALUES (1, 0, '协作空间', ?1)",
            params![now],
        )?;

        // 存量个人版 auth_config 自动平滑迁入 users(id='owner')
        self.conn.execute(
            "INSERT OR IGNORE INTO users (id, username, display_name, avatar_color, role, passphrase_hash, totp_secret_enc, totp_enabled, status, created_at, updated_at)
             SELECT 'owner', 'owner', '主人', '#f43d3f', 'owner', passphrase_hash, totp_secret_enc, totp_enabled, 'active', updated_at, updated_at
             FROM auth_config WHERE id = 1",
            [],
        )?;

        // 存量附件自动归属到 owner，确保平滑升级后可正常读取
        self.conn.execute(
            "INSERT OR IGNORE INTO attachment_owners (sha256, user_id, created_at)
             SELECT sha256, 'owner', created_at FROM attachments",
            [],
        )?;

        Ok(())
    }
}
