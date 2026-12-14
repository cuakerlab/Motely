use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::Utc;
use rusqlite::params;
use serde::Serialize;

use crate::blob::{compute_sha256_hex, validate_sha256, BlobStore};
use crate::crypto::{decrypt_stream_to_writer, encrypt_stream, StorageKey};
use crate::db::Database;
use crate::model::{CoreError, CoreResult};
use crate::{extract_attachment_refs, MotelyCore, SAFE_INLINE_IMAGE_MIMES};

const BACKUP_MAGIC: &[u8; 4] = b"MBK1";
const BACKUP_BUNDLE_MAGIC: &[u8; 4] = b"MBK2";
const ARCHIVE_MAGIC: &[u8; 4] = b"MAR1";

#[derive(Debug, Clone, Serialize)]
pub struct BackupManifest {
    pub created_at: String,
    pub snapshot_file: String,
    pub snapshot_sha256: String,
    pub snapshot_size: u64,
    pub notes_count: i64,
    pub locked_notes_count: i64,
    pub vault_items_count: i64,
    pub attachments_count: i64,
    pub encrypted_with: String,
    pub storage_key_included: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BackupFileInfo {
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub modified_at: i64,
    pub restorable_in_web: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreSummary {
    pub restored_from: String,
    pub format: String,
    pub notes_count: i64,
    pub locked_notes_count: i64,
    pub vault_items_count: i64,
    pub attachments_restored: usize,
    pub pre_restore_snapshot: String,
    pub storage_key_updated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportSummary {
    pub notes_exported: usize,
    pub attachments_exported: usize,
    pub skipped_locked: usize,
}

/// 校验备份文件名（防止路径穿越，仅允许安全文件名与合法后缀）
pub fn validate_backup_filename(name: &str) -> CoreResult<()> {
    if name.is_empty()
        || name.len() > 128
        || name.starts_with('.')
        || !name
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'.' | b'_' | b'-'))
    {
        return Err(CoreError::InvalidInput("无效的备份文件名".into()));
    }
    if !(name.ends_with(".motelybak") || name.ends_with(".age") || name.ends_with(".db")) {
        return Err(CoreError::InvalidInput(
            "仅支持 .motelybak、.age 或 .db 备份文件".into(),
        ));
    }
    Ok(())
}

impl MotelyCore {
    /// 生成一致性 SQLCipher 数据库热备份快照（绝不包含 storage.key）
    pub fn backup_database(&self, out_dir: &Path) -> CoreResult<(PathBuf, BackupManifest)> {
        fs::create_dir_all(out_dir)?;
        let ts = Utc::now().format("%Y%m%d-%H%M%S").to_string();
        let snap_name = format!("motely-{ts}.db");
        let snap_path = out_dir.join(&snap_name);
        if snap_path.exists() {
            fs::remove_file(&snap_path)?;
        }

        let (notes_count, locked_notes_count, vault_items_count, attachments_count) = {
            let db = self
                .db
                .lock()
                .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let path_str = snap_path.to_str().ok_or_else(|| {
                CoreError::InvalidInput("备份路径包含非 UTF-8 字符".into())
            })?;
            db.conn().execute("VACUUM INTO ?1", params![path_str])?;

            let notes_count: i64 = db.conn().query_row(
                "SELECT count(*) FROM notes WHERE deleted_at IS NULL AND is_locked = 0",
                [],
                |r| r.get(0),
            )?;
            let locked_notes_count: i64 = db.conn().query_row(
                "SELECT count(*) FROM notes WHERE deleted_at IS NULL AND is_locked = 1",
                [],
                |r| r.get(0),
            )?;
            let vault_items_count: i64 = db.conn().query_row(
                "SELECT count(*) FROM vault_items WHERE deleted_at IS NULL",
                [],
                |r| r.get(0),
            )?;
            let attachments_count: i64 = db.conn().query_row(
                "SELECT count(*) FROM attachments",
                [],
                |r| r.get(0),
            )?;
            (
                notes_count,
                locked_notes_count,
                vault_items_count,
                attachments_count,
            )
        };

        let bytes = fs::read(&snap_path)?;
        let snapshot_sha256 = compute_sha256_hex(&bytes);
        let snapshot_size = bytes.len() as u64;

        let manifest = BackupManifest {
            created_at: Utc::now().to_rfc3339(),
            snapshot_file: snap_name,
            snapshot_sha256,
            snapshot_size,
            notes_count,
            locked_notes_count,
            vault_items_count,
            attachments_count,
            encrypted_with: "sqlcipher".to_string(),
            storage_key_included: false,
        };
        let manifest_path = out_dir.join(format!("motely-{ts}.manifest.json"));
        fs::write(&manifest_path, serde_json::to_vec_pretty(&manifest).unwrap())?;

        Ok((snap_path, manifest))
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }

    /// 列出服务器 backups 目录中的可管理备份文件（按时间倒序）
    pub fn list_backups(&self) -> CoreResult<Vec<BackupFileInfo>> {
        let dir = self.backups_dir();
        if !dir.exists() {
            return Ok(Vec::new());
        }
        let mut items = Vec::new();
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            if !meta.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if validate_backup_filename(&name).is_err() {
                continue;
            }
            let kind = detect_backup_kind(&entry.path(), &name);
            let restorable_in_web = kind != "age";
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or_else(|| Utc::now().timestamp_millis());
            items.push(BackupFileInfo {
                name,
                kind,
                size: meta.len(),
                modified_at,
                restorable_in_web,
            });
        }
        items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at).then_with(|| b.name.cmp(&a.name)));
        Ok(items)
    }

    /// 创建密码保护的加密备份文件（include_attachments=true 生成 MBK2 全量包，false 生成 MBK1 数据库快照）
    pub fn create_encrypted_bundle(
        &self,
        out_dir: &Path,
        include_attachments: bool,
        salt: [u8; 16],
        key_32: [u8; 32],
    ) -> CoreResult<(PathBuf, BackupManifest)> {
        let (snap_path, mut manifest) = self.backup_database(out_dir)?;
        let stem = snap_path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| CoreError::InvalidInput("无效的快照文件名".into()))?;
        let bak_path = out_dir.join(format!("{stem}.motelybak"));

        if !include_attachments {
            manifest.encrypted_with = "argon2id+aes256gcm".to_string();
            let res = encrypt_backup_file(&snap_path, &bak_path, &key_32, &salt);
            let _ = fs::remove_file(&snap_path);
            res?;
            return Ok((bak_path, manifest));
        }

        manifest.encrypted_with = "argon2id+aes256gcm-v2".to_string();
        let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap_or_default();
        let att_files = collect_attachment_files(self.blobs.attachments_dir())?;

        // 先流式写入临时 MAR1 明文归档，再分块加密为 MBK2，最后立即清理明文归档与临时快照
        let archive_tmp = out_dir.join(format!(".mar1.{}.tmp", uuid::Uuid::new_v4()));
        let bak_tmp = out_dir.join(format!(".mbk2.{}.tmp", uuid::Uuid::new_v4()));

        let write_result = (|| -> CoreResult<()> {
            {
                let mut aw = BufWriter::new(File::create(&archive_tmp)?);
                aw.write_all(ARCHIVE_MAGIC)?;
                let count = 2u32
                    .checked_add(att_files.len() as u32)
                    .ok_or_else(|| CoreError::InvalidInput("附件数量过多".into()))?;
                aw.write_all(&count.to_be_bytes())?;

                write_archive_bytes_entry(&mut aw, "manifest.json", &manifest_bytes)?;
                write_archive_file_entry(&mut aw, "motely.db", &snap_path)?;
                for (rel_path, abs_path) in &att_files {
                    write_archive_file_entry(&mut aw, rel_path, abs_path)?;
                }
                aw.flush()?;
            }

            {
                let reader = BufReader::new(File::open(&archive_tmp)?);
                let mut writer = BufWriter::new(File::create(&bak_tmp)?);
                writer.write_all(BACKUP_BUNDLE_MAGIC)?;
                writer.write_all(&salt)?;
                encrypt_stream(&StorageKey::from_bytes(key_32), reader, &mut writer)?;
                writer.flush()?;
            }
            fs::rename(&bak_tmp, &bak_path)?;
            Ok(())
        })();

        let _ = fs::remove_file(&archive_tmp);
        let _ = fs::remove_file(&snap_path);
        if write_result.is_err() {
            let _ = fs::remove_file(&bak_tmp);
        }
        write_result?;
        Ok((bak_path, manifest))
    }

    /// 安全删除 backups 目录中的指定备份文件
    pub fn delete_backup(&self, name: &str) -> CoreResult<()> {
        validate_backup_filename(name)?;
        let path = self.backups_dir().join(name);
        if !path.exists() {
            return Err(CoreError::NotFound(format!("备份文件不存在: {name}")));
        }
        fs::remove_file(&path)?;
        // 若存在配套的 .manifest.json，一并清理
        if let Some(ts_stem) = name.split(".db").next() {
            let manifest = self.backups_dir().join(format!("{ts_stem}.manifest.json"));
            if manifest.exists() {
                let _ = fs::remove_file(manifest);
            }
        }
        Ok(())
    }

    /// 从备份文件（MBK2 / MBK1 / SQLCipher .db）校验并原子热恢复到当前数据目录
    pub fn restore_from_file<F>(
        &self,
        backup_path: &Path,
        derive_key: F,
        storage_key_override: Option<StorageKey>,
    ) -> CoreResult<RestoreSummary>
    where
        F: FnOnce(&[u8; 16]) -> CoreResult<[u8; 32]>,
    {
        if !backup_path.is_file() {
            return Err(CoreError::NotFound(format!(
                "备份文件不存在: {}",
                backup_path.display()
            )));
        }
        let source_name = backup_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("backup")
            .to_string();

        let stage_dir = self
            .data_dir
            .join("cache")
            .join(format!("restore-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&stage_dir)?;

        let result = self.restore_from_file_inner(
            backup_path,
            &source_name,
            &stage_dir,
            derive_key,
            storage_key_override,
        );
        let _ = fs::remove_dir_all(&stage_dir);
        result
    }

    fn restore_from_file_inner<F>(
        &self,
        backup_path: &Path,
        source_name: &str,
        stage_dir: &Path,
        derive_key: F,
        storage_key_override: Option<StorageKey>,
    ) -> CoreResult<RestoreSummary>
    where
        F: FnOnce(&[u8; 16]) -> CoreResult<[u8; 32]>,
    {
        let mut magic = [0u8; 4];
        {
            let mut f = File::open(backup_path)?;
            f.read_exact(&mut magic)
                .map_err(|e| CoreError::InvalidInput(format!("读取备份文件头失败: {e}")))?;
        }

        let staged_db = stage_dir.join("motely.db");
        let mut staged_attachments: Vec<(String, PathBuf)> = Vec::new();
        let format_label: String;

        if &magic == BACKUP_BUNDLE_MAGIC {
            format_label = "mbk2".to_string();
            let mar_path = stage_dir.join("archive.mar1");
            decrypt_mbk_payload(backup_path, BACKUP_BUNDLE_MAGIC, &mar_path, derive_key)?;
            staged_attachments = unpack_mar1_archive(&mar_path, stage_dir)?;
            let _ = fs::remove_file(&mar_path);
            if !staged_db.exists() {
                return Err(CoreError::InvalidInput("MBK2 归档中缺少 motely.db".into()));
            }
        } else if &magic == BACKUP_MAGIC {
            format_label = "mbk1".to_string();
            decrypt_mbk_payload(backup_path, BACKUP_MAGIC, &staged_db, derive_key)?;
        } else {
            format_label = "db".to_string();
            fs::copy(backup_path, &staged_db)?;
        }

        let current_key = self.storage_key();
        let mut storage_key_updated = false;
        let target_key = match storage_key_override {
            Some(k) => {
                if k.to_hex() != current_key.to_hex() {
                    if self.storage_key_from_env {
                        return Err(CoreError::InvalidInput(
                            "当前服务通过环境变量 MOTELY_STORAGE_KEY 锁定了存储密钥，请先更新环境变量或通过 CLI 离线恢复"
                                .into(),
                        ));
                    }
                    storage_key_updated = true;
                }
                k
            }
            None => current_key.clone(),
        };

        // 在动线上库前先完整验证解密与 SQLite integrity_check
        let (notes_count, locked_notes_count, vault_items_count, _db_att_count) =
            Database::verify_snapshot(&staged_db, &target_key)?;

        // 持锁执行：先留底当前库，再释放旧连接句柄并原子替换数据库与附件
        let mut db_guard = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;

        let pre_restore_dir = self.backups_dir();
        fs::create_dir_all(&pre_restore_dir)?;
        let pre_name = format!("pre-restore-{}.db", Utc::now().format("%Y%m%d-%H%M%S"));
        let pre_path = pre_restore_dir.join(&pre_name);
        if pre_path.exists() {
            fs::remove_file(&pre_path)?;
        }
        let pre_str = pre_path
            .to_str()
            .ok_or_else(|| CoreError::InvalidInput("留底快照路径无效".into()))?;
        db_guard.conn().execute("VACUUM INTO ?1", params![pre_str])?;

        // 使用内存占位连接替换原数据库连接，确保旧 motely.db 文件句柄及 WAL 在替换前关闭
        let placeholder = Database::open_in_memory_placeholder()?;
        let old_db = std::mem::replace(&mut *db_guard, placeholder);
        drop(old_db);

        let live_db = self.data_dir.join("motely.db");
        let _ = fs::remove_file(self.data_dir.join("motely.db-wal"));
        let _ = fs::remove_file(self.data_dir.join("motely.db-shm"));

        if let Err(replace_err) = replace_file_atomic(&staged_db, &live_db) {
            let _ = fs::copy(&pre_path, &live_db);
            if let Ok(reopened) = Database::open(&live_db, &current_key) {
                *db_guard = reopened;
            }
            return Err(replace_err);
        }

        if storage_key_updated {
            if let Err(e) = target_key.save_to_file_atomic(&self.data_dir.join("storage.key")) {
                let _ = fs::copy(&pre_path, &live_db);
                if let Ok(reopened) = Database::open(&live_db, &current_key) {
                    *db_guard = reopened;
                }
                return Err(e);
            }
            self.blobs.replace_key(target_key.clone());
        }

        match Database::open(&live_db, &target_key) {
            Ok(new_db) => {
                *db_guard = new_db;
            }
            Err(open_err) => {
                if storage_key_updated {
                    let _ = current_key.save_to_file_atomic(&self.data_dir.join("storage.key"));
                    self.blobs.replace_key(current_key.clone());
                }
                let _ = fs::copy(&pre_path, &live_db);
                if let Ok(reopened) = Database::open(&live_db, &current_key) {
                    *db_guard = reopened;
                }
                return Err(open_err);
            }
        }
        drop(db_guard);

        let mut attachments_restored = 0usize;
        if !staged_attachments.is_empty() {
            let att_base = self.blobs.attachments_dir();
            for (rel_path, src_path) in staged_attachments {
                let dst = att_base.join(&rel_path);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent)?;
                }
                replace_file_atomic(&src_path, &dst)?;
                attachments_restored += 1;
            }
            // 清空旧缩略图缓存，避免与恢复后的附件或新密钥不一致
            let thumbs_dir = self.blobs.thumbs_dir();
            if thumbs_dir.exists() {
                let _ = fs::remove_dir_all(thumbs_dir);
                let _ = fs::create_dir_all(thumbs_dir);
            }
        }

        Ok(RestoreSummary {
            restored_from: source_name.to_string(),
            format: format_label,
            notes_count,
            locked_notes_count,
            vault_items_count,
            attachments_restored,
            pre_restore_snapshot: pre_name,
            storage_key_updated,
        })
    }

    /// 导出为 Obsidian 兼容目录：`<笔记本>/<标题>_<id8>.md` + `attachments/<sha12>_<orig_name>`
    /// 已上锁私密笔记默认跳过，绝不写入明文导出物。
    pub fn export_obsidian_dir(&self, out_dir: &Path) -> CoreResult<ExportSummary> {
        let (entries, summary) = self.collect_obsidian_entries_for_user(crate::model::OWNER_USER_ID)?;
        fs::create_dir_all(out_dir)?;
        for (rel_path, content) in entries {
            let full = out_dir.join(&rel_path);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(full, content)?;
        }
        Ok(summary)
    }

    /// 生成 Obsidian 兼容标准 ZIP 压缩包字节流（默认 owner）
    pub fn export_obsidian_zip_bytes(&self) -> CoreResult<(Vec<u8>, ExportSummary)> {
        self.export_obsidian_zip_bytes_for_user(crate::model::OWNER_USER_ID)
    }

    pub fn export_obsidian_zip_bytes_for_user(
        &self,
        user_id: &str,
    ) -> CoreResult<(Vec<u8>, ExportSummary)> {
        let (entries, summary) = self.collect_obsidian_entries_for_user(user_id)?;
        Ok((build_store_zip(&entries), summary))
    }

    fn collect_obsidian_entries_for_user(
        &self,
        user_id: &str,
    ) -> CoreResult<(Vec<(String, Vec<u8>)>, ExportSummary)> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;

        let mut nb_names: HashMap<String, String> = HashMap::new();
        {
            // 导出目录名跟随用户自己看到的称呼：改名过的笔记本不该在导出里还是默认名
            let mut stmt = db.conn().prepare(
                "SELECT nb.id, COALESCE(nn.name, nb.name)
                 FROM notebooks nb
                 LEFT JOIN notebook_names nn ON nn.notebook_id = nb.id AND nn.user_id = ?1
                 WHERE nb.deleted_at IS NULL",
            )?;
            let rows = stmt.query_map(params![user_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (id, name) = row?;
                nb_names.insert(id, name);
            }
        }

        let mut stmt = db.conn().prepare(
            "SELECT id, notebook_id, title, body_md, is_locked, updated_at
             FROM notes
             WHERE deleted_at IS NULL AND COALESCE(owner_id, 'owner') = ?1
             ORDER BY notebook_id ASC, updated_at DESC",
        )?;
        let rows = stmt.query_map(params![user_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)? != 0,
                r.get::<_, i64>(5)?,
            ))
        })?;

        let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
        let mut att_files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut notes_exported = 0usize;
        let mut skipped_locked = 0usize;

        for row in rows {
            let (id, nb_id, title, body_md, is_locked, updated_at) = row?;
            if is_locked {
                skipped_locked += 1;
                continue;
            }

            let nb_name = nb_names
                .get(&nb_id)
                .map(String::as_str)
                .unwrap_or(&nb_id);
            let safe_nb = sanitize_path_segment(nb_name, "inbox");
            let safe_title = sanitize_path_segment(&title, "untitled");

            let mut rewritten_body = body_md.clone();
            for sha in extract_attachment_refs(&body_md) {
                if let Ok(meta) = self.get_attachment_meta_inner(db.conn(), &sha) {
                    if meta.e2ee {
                        continue;
                    }
                    let att_rel = format!(
                        "attachments/{}_{}",
                        &sha[..12],
                        sanitize_path_segment(&meta.orig_name, "file.bin")
                    );
                    if !att_files.contains_key(&att_rel) {
                        if let Ok(raw) = self.blobs.get(&sha) {
                            att_files.insert(att_rel.clone(), raw);
                        }
                    }
                    rewritten_body = rewritten_body.replace(
                        &format!("attachment://{sha}"),
                        &format!("../{att_rel}"),
                    );
                }
            }

            let tags = crate::search::extract_tags(&body_md);
            let mut frontmatter = String::from("---\n");
            frontmatter.push_str(&format!("title: {}\n", serde_json::to_string(&title).unwrap_or_default()));
            frontmatter.push_str(&format!("notebook: {}\n", serde_json::to_string(nb_name).unwrap_or_default()));
            if !tags.is_empty() {
                frontmatter.push_str("tags:\n");
                for t in &tags {
                    frontmatter.push_str(&format!("  - {t}\n"));
                }
            }
            frontmatter.push_str(&format!("updated_at: {updated_at}\n---\n\n"));

            let md_content = format!("{frontmatter}{rewritten_body}");
            let md_path = format!("{safe_nb}/{safe_title}_{}.md", &id[..8]);
            entries.push((md_path, md_content.into_bytes()));
            notes_exported += 1;
        }

        let attachments_exported = att_files.len();
        for (k, v) in att_files {
            entries.push((k, v));
        }

        Ok((
            entries,
            ExportSummary {
                notes_exported,
                attachments_exported,
                skipped_locked,
            },
        ))
    }

    /// 遍历非 E2EE 安全位图附件并重建 w=256/1200 WebP 缩略图缓存
    pub fn rebuild_thumbnails(&self) -> CoreResult<usize> {
        let targets: Vec<String> = {
            let db = self
                .db
                .lock()
                .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let mut stmt = db.conn().prepare(
                "SELECT sha256, mime FROM attachments WHERE is_image = 1 AND e2ee = 0",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            let mut out = Vec::new();
            for row in rows {
                let (sha, mime) = row?;
                if SAFE_INLINE_IMAGE_MIMES.contains(&mime.as_str()) {
                    out.push(sha);
                }
            }
            out
        };

        let mut rebuilt = 0usize;
        for sha in targets {
            if let Ok(raw) = self.blobs.get(&sha) {
                if self.process_inline_image(&sha, &raw).is_ok() {
                    rebuilt += 1;
                }
            }
        }
        Ok(rebuilt)
    }

    /// 清理超过 keep_days 天的明文历史版本快照
    pub fn prune_old_revisions(&self, keep_days: i64) -> CoreResult<usize> {
        let cutoff = Utc::now().timestamp_millis() - keep_days.max(0) * 86_400_000;
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let deleted = db.conn().execute(
            "DELETE FROM note_revisions WHERE created_at < ?1",
            params![cutoff],
        )?;
        Ok(deleted)
    }
}

/// 将任意备份文件以独立 32B 密钥 + salt 做流式 AES-256-GCM 封装（头部 MBK1 + 16B salt）
pub fn encrypt_backup_file(
    src: &Path,
    dst: &Path,
    key_32: &[u8; 32],
    salt: &[u8; 16],
) -> CoreResult<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = dst.with_extension("motelybak.tmp");
    let reader = BufReader::new(File::open(src)?);
    let mut writer = BufWriter::new(File::create(&tmp)?);
    writer.write_all(BACKUP_MAGIC)?;
    writer.write_all(salt)?;
    encrypt_stream(&StorageKey::from_bytes(*key_32), reader, &mut writer)?;
    writer.flush()?;
    fs::rename(tmp, dst)?;
    Ok(())
}

/// 解密由 encrypt_backup_file 生成的 `.motelybak` 备份文件
pub fn decrypt_backup_file_with_deriver<F>(
    src: &Path,
    dst: &Path,
    derive_key: F,
) -> CoreResult<()>
where
    F: FnOnce(&[u8; 16]) -> CoreResult<[u8; 32]>,
{
    decrypt_mbk_payload(src, BACKUP_MAGIC, dst, derive_key)
}

fn decrypt_mbk_payload<F>(
    src: &Path,
    expected_magic: &[u8; 4],
    dst: &Path,
    derive_key: F,
) -> CoreResult<()>
where
    F: FnOnce(&[u8; 16]) -> CoreResult<[u8; 32]>,
{
    let mut reader = BufReader::new(File::open(src)?);
    let mut magic = [0u8; 4];
    reader
        .read_exact(&mut magic)
        .map_err(|e| CoreError::Crypto(format!("读取备份文件头失败: {e}")))?;
    if &magic != expected_magic {
        return Err(CoreError::Crypto("备份文件魔数不匹配".into()));
    }
    let mut salt = [0u8; 16];
    reader
        .read_exact(&mut salt)
        .map_err(|e| CoreError::Crypto(format!("读取备份 Salt 失败: {e}")))?;
    let key_32 = derive_key(&salt)?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut writer = BufWriter::new(File::create(dst)?);
    decrypt_stream_to_writer(&StorageKey::from_bytes(key_32), reader, &mut writer)?;
    writer.flush()?;
    Ok(())
}

fn detect_backup_kind(path: &Path, name: &str) -> String {
    if name.ends_with(".age") {
        return "age".to_string();
    }
    if name.ends_with(".db") {
        return "db".to_string();
    }
    let mut magic = [0u8; 4];
    if let Ok(mut f) = File::open(path) {
        if f.read_exact(&mut magic).is_ok() {
            if &magic == BACKUP_BUNDLE_MAGIC {
                return "mbk2".to_string();
            }
            if &magic == BACKUP_MAGIC {
                return "mbk1".to_string();
            }
        }
    }
    "mbk1".to_string()
}

fn collect_attachment_files(att_root: &Path) -> CoreResult<Vec<(String, PathBuf)>> {
    let mut out = Vec::new();
    if !att_root.exists() {
        return Ok(out);
    }
    for l1 in fs::read_dir(att_root)? {
        let l1 = l1?;
        if !l1.file_type()?.is_dir() {
            continue;
        }
        let d1 = l1.file_name().to_string_lossy().to_string();
        if d1.len() != 2 || !d1.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            continue;
        }
        for l2 in fs::read_dir(l1.path())? {
            let l2 = l2?;
            if !l2.file_type()?.is_dir() {
                continue;
            }
            let d2 = l2.file_name().to_string_lossy().to_string();
            if d2.len() != 2 || !d2.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
                continue;
            }
            for item in fs::read_dir(l2.path())? {
                let item = item?;
                if !item.file_type()?.is_file() {
                    continue;
                }
                let fname = item.file_name().to_string_lossy().to_string();
                if validate_sha256(&fname).is_ok() && fname.starts_with(&format!("{d1}{d2}")) {
                    out.push((format!("attachments/{d1}/{d2}/{fname}"), item.path()));
                }
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

fn write_archive_bytes_entry(w: &mut impl Write, rel_path: &str, data: &[u8]) -> CoreResult<()> {
    let pb = rel_path.as_bytes();
    let plen = u32::try_from(pb.len())
        .map_err(|_| CoreError::InvalidInput("归档路径过长".into()))?;
    let dlen = data.len() as u64;
    w.write_all(&plen.to_be_bytes())?;
    w.write_all(&dlen.to_be_bytes())?;
    w.write_all(pb)?;
    w.write_all(data)?;
    Ok(())
}

fn write_archive_file_entry(w: &mut impl Write, rel_path: &str, abs_path: &Path) -> CoreResult<()> {
    let mut f = BufReader::new(File::open(abs_path)?);
    let dlen = f.get_ref().metadata()?.len();
    let pb = rel_path.as_bytes();
    let plen = u32::try_from(pb.len())
        .map_err(|_| CoreError::InvalidInput("归档路径过长".into()))?;
    w.write_all(&plen.to_be_bytes())?;
    w.write_all(&dlen.to_be_bytes())?;
    w.write_all(pb)?;
    let copied = io::copy(&mut f, w)?;
    if copied != dlen {
        return Err(CoreError::Io(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "读取附件写入归档长度不一致",
        )));
    }
    Ok(())
}

fn validate_mar_rel_path(rel_path: &str) -> CoreResult<Option<String>> {
    if rel_path == "manifest.json" || rel_path == "motely.db" {
        return Ok(None);
    }
    if let Some(sub) = rel_path.strip_prefix("attachments/") {
        let parts: Vec<&str> = sub.split('/').collect();
        if parts.len() == 3
            && parts[0].len() == 2
            && parts[1].len() == 2
            && validate_sha256(parts[2]).is_ok()
            && parts[2].starts_with(&format!("{}{}", parts[0], parts[1]))
        {
            return Ok(Some(sub.to_string()));
        }
    }
    Err(CoreError::InvalidInput(format!(
        "归档包含非法路径条目: {rel_path}"
    )))
}

fn unpack_mar1_archive(mar_path: &Path, stage_dir: &Path) -> CoreResult<Vec<(String, PathBuf)>> {
    let mut r = BufReader::new(File::open(mar_path)?);
    let mut magic = [0u8; 4];
    r.read_exact(&mut magic)
        .map_err(|e| CoreError::InvalidInput(format!("读取归档头失败: {e}")))?;
    if &magic != ARCHIVE_MAGIC {
        return Err(CoreError::InvalidInput("无效的 Motely 归档流 (MAR1)".into()));
    }
    let mut cnt_buf = [0u8; 4];
    r.read_exact(&mut cnt_buf)?;
    let count = u32::from_be_bytes(cnt_buf);
    if count > 1_000_000 {
        return Err(CoreError::InvalidInput("归档条目数异常".into()));
    }

    let mut attachments = Vec::new();
    for _ in 0..count {
        let mut plen_buf = [0u8; 4];
        let mut dlen_buf = [0u8; 8];
        r.read_exact(&mut plen_buf)?;
        r.read_exact(&mut dlen_buf)?;
        let plen = u32::from_be_bytes(plen_buf) as usize;
        let dlen = u64::from_be_bytes(dlen_buf);
        if plen == 0 || plen > 512 {
            return Err(CoreError::InvalidInput("归档路径长度异常".into()));
        }
        let mut pbuf = vec![0u8; plen];
        r.read_exact(&mut pbuf)?;
        let rel_path = String::from_utf8(pbuf)
            .map_err(|_| CoreError::InvalidInput("归档路径非有效 UTF-8".into()))?;

        let att_sub = validate_mar_rel_path(&rel_path)?;
        let out_path = if let Some(ref sub) = att_sub {
            let p = stage_dir.join("attachments").join(sub);
            attachments.push((sub.clone(), p.clone()));
            p
        } else {
            stage_dir.join(&rel_path)
        };
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut limited = (&mut r).take(dlen);
        let mut out_file = BufWriter::new(File::create(&out_path)?);
        let copied = io::copy(&mut limited, &mut out_file)?;
        if copied != dlen {
            return Err(CoreError::InvalidInput("归档内容提前截断".into()));
        }
        out_file.flush()?;
    }
    Ok(attachments)
}

fn replace_file_atomic(src: &Path, dst: &Path) -> CoreResult<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    let tmp = dst.with_extension(format!("restore.{}.tmp", uuid::Uuid::new_v4()));
    fs::copy(src, &tmp)?;
    fs::rename(&tmp, dst)?;
    let _ = fs::remove_file(src);
    Ok(())
}

fn sanitize_path_segment(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0') {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// 标准 IEEE 802.3 CRC32（仅用于 ZIP 存储头校验）
fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320u32 & mask);
        }
    }
    !crc
}

/// 构建无外部依赖的标准 STORE 模式 ZIP（兼容 UTF-8 文件名）
pub fn build_store_zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();

    for (name, data) in entries {
        let name_bytes = name.as_bytes();
        let name_len = name_bytes.len().min(u16::MAX as usize) as u16;
        let crc = crc32_ieee(data);
        let size = data.len() as u32;
        let offset = out.len() as u32;

        // Local File Header (PK\x03\x04)
        out.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed: 2.0
        out.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 filename flag
        out.extend_from_slice(&0u16.to_le_bytes()); // method: STORE
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(&name_bytes[..name_len as usize]);
        out.extend_from_slice(data);

        // Central Directory Header (PK\x01\x02)
        central.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0x0800u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(&name_bytes[..name_len as usize]);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    let count = entries.len() as u16;
    out.extend_from_slice(&central);

    // End of Central Directory (PK\x05\x06)
    out.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::model::{CreateNoteInput, LockNoteInput};
    use image::{ImageBuffer, Rgba};
    use std::io::Cursor;
    use tempfile::tempdir;

    #[test]
    fn vacuum_backup_produces_valid_encrypted_snapshot_and_motelybak_roundtrip() {
        let dir = tempdir().unwrap();
        let key = StorageKey::generate();
        let core = MotelyCore::open(dir.path(), Some(key.clone())).unwrap();
        core.create_note(CreateNoteInput {
            notebook_id: Some("work".into()),
            title: "备份测试笔记".into(),
            body_md: "内容保持一致性".into(),
            pinned: false,
            ..Default::default()
        })
        .unwrap();

        let bak_dir = dir.path().join("backups");
        let (snap_path, manifest) = core.backup_database(&bak_dir).unwrap();
        assert_eq!(manifest.notes_count, 1);
        assert!(!manifest.storage_key_included);
        assert!(snap_path.exists());

        // 验证快照本身仍然受 SQLCipher 密钥保护
        assert!(Database::open(&snap_path, &StorageKey::generate()).is_err());
        let opened = Database::open(&snap_path, &key).unwrap();
        let cnt: i64 = opened
            .conn()
            .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cnt, 1);

        // 验证 .motelybak 加解密往返一致
        let salt = [7u8; 16];
        let enc_key = [42u8; 32];
        let bak_file = bak_dir.join("test.motelybak");
        let restored_file = bak_dir.join("restored.db");
        encrypt_backup_file(&snap_path, &bak_file, &enc_key, &salt).unwrap();
        decrypt_backup_file_with_deriver(&bak_file, &restored_file, |s| {
            assert_eq!(s, &salt);
            Ok(enc_key)
        })
        .unwrap();
        assert_eq!(fs::read(&snap_path).unwrap(), fs::read(&restored_file).unwrap());
    }

    #[test]
    fn obsidian_export_rewrites_attachments_skips_locked_and_builds_valid_zip() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), Some(StorageKey::generate())).unwrap();

        let pdf = core
            .save_attachment("design.pdf", b"%PDF-1.4\nhello")
            .unwrap();
        let _normal = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                title: "项目架构".into(),
                body_md: format!("#架构\n\n[设计稿](attachment://{})\n", pdf.sha256),
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        let to_lock = core
            .create_note(CreateNoteInput {
                notebook_id: Some("inbox".into()),
                title: "不可导出私密".into(),
                body_md: "顶级机密明文".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();
        core.lock_note(
            &to_lock.id,
            LockNoteInput {
            title_hint: None,
                title_placeholder: Some("🔒 私密笔记".into()),
                ciphertext: "deadbeef".into(),
                enc_nonce: "aa".repeat(12),
                base_version: to_lock.version,
            },
        )
        .unwrap();

        let out_dir = dir.path().join("export");
        let summary = core.export_obsidian_dir(&out_dir).unwrap();
        assert_eq!(summary.notes_exported, 1);
        assert_eq!(summary.attachments_exported, 1);
        assert_eq!(summary.skipped_locked, 1);

        let att_path = out_dir.join(format!("attachments/{}_design.pdf", &pdf.sha256[..12]));
        assert!(att_path.exists());

        // 改名后导出目录与 frontmatter 跟随用户自己的称呼，而不是默认名
        core.rename_notebook_for_user(crate::model::OWNER_USER_ID, "work", Some("项目"))
            .unwrap();
        let renamed_dir = dir.path().join("export-renamed");
        core.export_obsidian_dir(&renamed_dir).unwrap();
        let renamed_nb_dir = renamed_dir.join("项目");
        assert!(renamed_nb_dir.is_dir(), "导出目录应使用自定义名");
        let md = fs::read_dir(&renamed_nb_dir)
            .unwrap()
            .next()
            .unwrap()
            .unwrap();
        let body = fs::read_to_string(md.path()).unwrap();
        assert!(body.contains("notebook: \"项目\""), "frontmatter 应记录自定义名");

        let (zip_bytes, zip_sum) = core.export_obsidian_zip_bytes().unwrap();
        assert_eq!(zip_sum.notes_exported, 1);
        assert!(zip_bytes.starts_with(b"PK\x03\x04"));
        assert!(zip_bytes.windows(4).any(|w| w == b"PK\x05\x06"));
    }

    #[test]
    fn doctor_counts_and_rebuild_thumbnails_work() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), Some(StorageKey::generate())).unwrap();

        let img = ImageBuffer::from_pixel(4, 4, Rgba([244u8, 61, 63, 255]));
        let mut png_bytes = Cursor::new(Vec::new());
        img.write_to(&mut png_bytes, image::ImageFormat::Png).unwrap();
        let att = core.save_attachment("dot.png", &png_bytes.into_inner()).unwrap();

        // 删除缩略图后验证 rebuild_thumbnails 可重新生成
        let thumb_256 = core.blobs().thumb_path(&att.sha256, 256).unwrap();
        fs::remove_file(&thumb_256).unwrap();
        assert!(!thumb_256.exists());

        let rebuilt = core.rebuild_thumbnails().unwrap();
        assert_eq!(rebuilt, 1);
        assert!(thumb_256.exists());

        let report = core.doctor().unwrap();
        assert!(report.sqlcipher_ok);
        assert_eq!(report.attachments_count, 1);
        assert_eq!(report.orphan_attachments_count, 1);
    }

    #[test]
    fn mbk2_bundle_backup_list_delete_and_hot_restore() {
        let dir = tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        let att = core.save_attachment("hello.txt", b"secret-attachment-data").unwrap();
        let note = core
            .create_note(CreateNoteInput {
                notebook_id: Some("work".into()),
                title: "热恢复前的重要笔记".into(),
                body_md: format!("内容：[文件](attachment://{})\n", att.sha256),
                pinned: true,
                ..Default::default()
            })
            .unwrap();

        let salt = [9u8; 16];
        let bak_key = [77u8; 32];
        let (bak_path, manifest) = core
            .create_encrypted_bundle(&core.backups_dir(), true, salt, bak_key)
            .unwrap();
        assert_eq!(manifest.notes_count, 1);
        assert_eq!(manifest.attachments_count, 1);
        assert_eq!(manifest.encrypted_with, "argon2id+aes256gcm-v2");

        // 列出备份验证类型识别
        let listed = core.list_backups().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].kind, "mbk2");
        assert!(listed[0].restorable_in_web);

        // 模拟数据被破坏/误删并清理附件
        core.delete_note(&note.id).unwrap();
        core.purge_note(&note.id).unwrap();
        core.blobs().delete(&att.sha256).unwrap();
        assert!(core.get_note(&note.id).is_err());
        assert!(!core.blobs().exists(&att.sha256).unwrap());

        // 错误密钥应被拒绝，不破坏当前库
        assert!(core
            .restore_from_file(&bak_path, |_| Ok([1u8; 32]), None)
            .is_err());

        // 使用正确密钥热恢复（无需重启实例）
        let summary = core
            .restore_from_file(
                &bak_path,
                |s| {
                    assert_eq!(s, &salt);
                    Ok(bak_key)
                },
                None,
            )
            .unwrap();
        assert_eq!(summary.format, "mbk2");
        assert_eq!(summary.notes_count, 1);
        assert_eq!(summary.attachments_restored, 1);
        assert!(!summary.storage_key_updated);
        assert!(summary.pre_restore_snapshot.starts_with("pre-restore-"));
        assert!(core.backups_dir().join(&summary.pre_restore_snapshot).exists());

        // 校验笔记与附件均已完整还原
        let restored_note = core.get_note(&note.id).unwrap();
        assert_eq!(restored_note.title, "热恢复前的重要笔记");
        assert_eq!(
            core.blobs().get(&att.sha256).unwrap(),
            b"secret-attachment-data"
        );

        // 校验文件名校验与安全删除
        assert!(validate_backup_filename("../evil.motelybak").is_err());
        assert!(validate_backup_filename("evil.txt").is_err());
        core.delete_backup(&listed[0].name).unwrap();
        assert!(!bak_path.exists());
    }

    #[test]
    fn cross_machine_restore_updates_storage_key() {
        let src_dir = tempdir().unwrap();
        let src_core = MotelyCore::open(src_dir.path(), None).unwrap();
        let src_key = src_core.storage_key();

        let att = src_core.save_attachment("doc.bin", b"cross-host-payload").unwrap();
        let note = src_core
            .create_note(CreateNoteInput {
                notebook_id: Some("inbox".into()),
                title: "跨机迁移笔记".into(),
                body_md: "migrate ok".into(),
                pinned: false,
                ..Default::default()
            })
            .unwrap();

        let salt = [3u8; 16];
        let bak_key = [88u8; 32];
        let (bak_path, _) = src_core
            .create_encrypted_bundle(&src_core.backups_dir(), true, salt, bak_key)
            .unwrap();

        // 目标新服务器有完全不同的默认 storage.key
        let dst_dir = tempdir().unwrap();
        let dst_core = MotelyCore::open(dst_dir.path(), None).unwrap();
        assert_ne!(dst_core.storage_key().to_hex(), src_key.to_hex());

        // 不提供原 storage.key 时应提示解密失败
        assert!(dst_core
            .restore_from_file(&bak_path, |_| Ok(bak_key), None)
            .is_err());

        // 提供原 storage.key 跨机热恢复成功并持久化新密钥
        let summary = dst_core
            .restore_from_file(&bak_path, |_| Ok(bak_key), Some(src_key.clone()))
            .unwrap();
        assert!(summary.storage_key_updated);
        assert_eq!(dst_core.storage_key().to_hex(), src_key.to_hex());
        assert_eq!(dst_core.get_note(&note.id).unwrap().title, "跨机迁移笔记");
        assert_eq!(
            dst_core.blobs().get(&att.sha256).unwrap(),
            b"cross-host-payload"
        );
        let persisted = StorageKey::load_or_create_file(&dst_dir.path().join("storage.key")).unwrap();
        assert_eq!(persisted.to_hex(), src_key.to_hex());
    }
}
