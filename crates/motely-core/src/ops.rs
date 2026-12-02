use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use chrono::Utc;
use rusqlite::params;
use serde::Serialize;

use crate::blob::{compute_sha256_hex, BlobStore};
use crate::crypto::{decrypt_stream, encrypt_stream, StorageKey};
use crate::model::{CoreError, CoreResult};
use crate::{extract_attachment_refs, MotelyCore, SAFE_INLINE_IMAGE_MIMES};

const BACKUP_MAGIC: &[u8; 4] = b"MBK1";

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
pub struct ExportSummary {
    pub notes_exported: usize,
    pub attachments_exported: usize,
    pub skipped_locked: usize,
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

    /// 导出为 Obsidian 兼容目录：`<笔记本>/<标题>_<id8>.md` + `attachments/<sha12>_<orig_name>`
    /// 已上锁私密笔记默认跳过，绝不写入明文导出物。
    pub fn export_obsidian_dir(&self, out_dir: &Path) -> CoreResult<ExportSummary> {
        let (entries, summary) = self.collect_obsidian_entries()?;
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

    /// 生成 Obsidian 兼容标准 ZIP 压缩包字节流
    pub fn export_obsidian_zip_bytes(&self) -> CoreResult<(Vec<u8>, ExportSummary)> {
        let (entries, summary) = self.collect_obsidian_entries()?;
        Ok((build_store_zip(&entries), summary))
    }

    fn collect_obsidian_entries(&self) -> CoreResult<(Vec<(String, Vec<u8>)>, ExportSummary)> {
        let db = self
            .db
            .lock()
            .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;

        let mut nb_names: HashMap<String, String> = HashMap::new();
        {
            let mut stmt = db.conn().prepare("SELECT id, name FROM notebooks")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (id, name) = row?;
                nb_names.insert(id, name);
            }
        }

        let mut stmt = db.conn().prepare(
            "SELECT id, notebook_id, title, body_md, is_locked, updated_at
             FROM notes
             WHERE deleted_at IS NULL
             ORDER BY notebook_id ASC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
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
    let mut reader = BufReader::new(File::open(src)?);
    let mut magic = [0u8; 4];
    reader
        .read_exact(&mut magic)
        .map_err(|e| CoreError::Crypto(format!("读取备份文件头失败: {e}")))?;
    if &magic != BACKUP_MAGIC {
        return Err(CoreError::Crypto("不是有效的 Motely 备份文件 (MBK1)".into()));
    }
    let mut salt = [0u8; 16];
    reader
        .read_exact(&mut salt)
        .map_err(|e| CoreError::Crypto(format!("读取备份 Salt 失败: {e}")))?;
    let key_32 = derive_key(&salt)?;
    let plain = decrypt_stream(&StorageKey::from_bytes(key_32), reader)?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(dst, plain)?;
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
            })
            .unwrap();

        let to_lock = core
            .create_note(CreateNoteInput {
                notebook_id: Some("inbox".into()),
                title: "不可导出私密".into(),
                body_md: "顶级机密明文".into(),
                pinned: false,
            })
            .unwrap();
        core.lock_note(
            &to_lock.id,
            LockNoteInput {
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
}
