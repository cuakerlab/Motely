use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Cursor, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::Utc;
use image::ImageReader;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::blob::{validate_sha256, BlobStore};
use crate::crypto::{
    decrypt_stream, encrypt_reader_with_sha256, encrypt_stream, verify_encrypted_file_sha256,
    DecryptingReader,
};
use crate::model::{
    validate_drop_visibility, AttachmentMeta, CoreError, CoreResult, OWNER_USER_ID,
};
use crate::{
    detect_mime, encode_thumbnail_bytes, sanitize_filename, MotelyCore, MAX_IMAGE_DIM,
    MAX_IMAGE_PIXELS, SAFE_INLINE_IMAGE_MIMES,
};

pub const DROP_DEFAULT_TTL_SECS: i64 = 7 * 24 * 3600;
pub const DROP_THUMB_MAX_BYTES: u64 = 20 * 1024 * 1024;
const SNIFF_HEAD_BYTES: usize = 8192;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DropFile {
    pub id: String,
    pub orig_name: String,
    pub mime: String,
    pub is_image: bool,
    pub size: i64,
    pub sha256: String,
    pub note: String,
    pub source_device: String,
    pub pinned: bool,
    pub expires_at: Option<i64>,
    pub download_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default = "default_owner_id")]
    pub owner_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default = "default_drop_visibility")]
    pub visibility: String,
}

fn default_owner_id() -> String {
    OWNER_USER_ID.to_string()
}

fn default_drop_visibility() -> String {
    "private".to_string()
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateDropInput {
    pub note: Option<String>,
    pub pinned: Option<bool>,
    pub ttl_secs: Option<i64>,
    pub orig_name: Option<String>,
    #[serde(default)]
    pub visibility: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DropStats {
    pub total_count: i64,
    pub total_bytes: i64,
    pub pinned_count: i64,
    pub expired_pending_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BlobVerifyFailure {
    pub scope: String, // "attachment" | "drop"
    pub id: String,
    pub orig_name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BlobIntegrityReport {
    pub checked_at: i64,
    pub attachments_checked: usize,
    pub drop_files_checked: usize,
    pub ok_count: usize,
    pub failed: Vec<BlobVerifyFailure>,
}

struct HeadCaptureReader<R: Read> {
    inner: R,
    head: Vec<u8>,
    max_head: usize,
}

impl<R: Read> HeadCaptureReader<R> {
    fn new(inner: R, max_head: usize) -> Self {
        Self {
            inner,
            head: Vec::with_capacity(max_head.min(8192)),
            max_head,
        }
    }
}

impl<R: Read> Read for HeadCaptureReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n > 0 && self.head.len() < self.max_head {
            let take = (self.max_head - self.head.len()).min(n);
            self.head.extend_from_slice(&buf[..take]);
        }
        Ok(n)
    }
}

pub(crate) fn validate_drop_id(id: &str) -> CoreResult<()> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_'))
    {
        return Err(CoreError::InvalidInput("无效的中转文件标识".into()));
    }
    Ok(())
}

pub fn matches_drop_kind(mime: &str, is_image: bool, kind: &str) -> bool {
    let k = kind.trim().to_ascii_lowercase();
    if k.is_empty() || k == "all" {
        return true;
    }
    let m = mime.to_ascii_lowercase();
    match k.as_str() {
        "image" => is_image || m.starts_with("image/"),
        "archive" => {
            m.contains("zip")
                || m.contains("tar")
                || m.contains("gzip")
                || m.contains("7z")
                || m.contains("rar")
                || m.contains("xz")
                || m.contains("bzip")
        }
        "document" => {
            m.starts_with("text/")
                || m.contains("pdf")
                || m.contains("word")
                || m.contains("excel")
                || m.contains("powerpoint")
                || m.contains("officedocument")
                || m.contains("json")
                || m.contains("csv")
                || m.contains("markdown")
        }
        "media" => m.starts_with("video/") || m.starts_with("audio/"),
        "other" => {
            !matches_drop_kind(mime, is_image, "image")
                && !matches_drop_kind(mime, is_image, "archive")
                && !matches_drop_kind(mime, is_image, "document")
                && !matches_drop_kind(mime, is_image, "media")
        }
        _ => true,
    }
}

const DROP_SELECT_SQL: &str = "SELECT d.id, d.orig_name, d.mime, d.is_image, d.size, d.sha256, d.note, d.source_device,
    d.pinned, d.expires_at, d.download_count, d.created_at, d.updated_at,
    COALESCE(d.owner_id, 'owner') AS owner_id,
    COALESCE(u.display_name, u.username, CASE WHEN COALESCE(d.owner_id, 'owner') = 'owner' THEN '管理员' ELSE '成员' END) AS owner_name,
    COALESCE(d.visibility, 'private') AS visibility
FROM drop_files d
LEFT JOIN users u ON u.id = COALESCE(d.owner_id, 'owner')";

fn drop_file_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<DropFile> {
    Ok(DropFile {
        id: r.get(0)?,
        orig_name: r.get(1)?,
        mime: r.get(2)?,
        is_image: r.get::<_, i64>(3)? != 0,
        size: r.get(4)?,
        sha256: r.get(5)?,
        note: r.get(6)?,
        source_device: r.get(7)?,
        pinned: r.get::<_, i64>(8)? != 0,
        expires_at: r.get(9)?,
        download_count: r.get(10)?,
        created_at: r.get(11)?,
        updated_at: r.get(12)?,
        owner_id: r.get(13)?,
        owner_name: r.get(14)?,
        visibility: r.get(15)?,
    })
}

fn can_view_drop(user_id: &str, drop: &DropFile) -> bool {
    drop.owner_id == user_id || drop.visibility == "family"
}

fn can_modify_drop(user_id: &str, is_owner: bool, drop: &DropFile) -> bool {
    drop.owner_id == user_id || (is_owner && drop.visibility == "family")
}

fn generate_drop_thumb_if_safe(
    key: &crate::crypto::StorageKey,
    enc_path: &Path,
    thumb_path: &Path,
) -> CoreResult<()> {
    let f = File::open(enc_path)?;
    let plain = decrypt_stream(key, BufReader::new(f))?;
    let reader = ImageReader::new(Cursor::new(&plain))
        .with_guessed_format()
        .map_err(|e| CoreError::InvalidInput(format!("无法识别图片格式: {e}")))?;
    let (w, h) = reader
        .into_dimensions()
        .map_err(|e| CoreError::InvalidInput(format!("读取图片尺寸失败: {e}")))?;
    if w == 0
        || h == 0
        || w > MAX_IMAGE_DIM
        || h > MAX_IMAGE_DIM
        || u64::from(w) * u64::from(h) > MAX_IMAGE_PIXELS
    {
        return Err(CoreError::InvalidInput("图片尺寸超出缩略图限制".into()));
    }
    let img = ImageReader::new(Cursor::new(&plain))
        .with_guessed_format()
        .map_err(|e| CoreError::InvalidInput(e.to_string()))?
        .decode()
        .map_err(|e| CoreError::InvalidInput(format!("解码缩略图失败: {e}")))?;
    let Some(thumb) = encode_thumbnail_bytes(&img, 256) else {
        return Ok(());
    };
    if let Some(parent) = thumb_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = thumb_path.with_extension("webp.tmp");
    {
        let out = File::create(&tmp)?;
        encrypt_stream(key, Cursor::new(&thumb), BufWriter::new(out))?;
    }
    fs::rename(&tmp, thumb_path)?;
    Ok(())
}

impl MotelyCore {
    pub fn drop_dir(&self) -> PathBuf {
        self.data_dir.join("drop")
    }

    pub fn drop_thumbs_dir(&self) -> PathBuf {
        self.data_dir.join("cache").join("drop_thumbs")
    }

    pub fn uploads_tmp_dir(&self) -> PathBuf {
        self.data_dir.join("uploads_tmp")
    }

    pub fn drop_file_path(&self, id: &str) -> CoreResult<PathBuf> {
        validate_drop_id(id)?;
        Ok(self.drop_dir().join(format!("{id}.enc")))
    }

    pub fn drop_thumb_path(&self, id: &str) -> CoreResult<PathBuf> {
        validate_drop_id(id)?;
        Ok(self.drop_thumbs_dir().join(format!("{id}_256.enc")))
    }

    /// 流式校验并加密写入中转站文件（零内存囤积）
    #[allow(clippy::too_many_arguments)]
    pub fn save_drop_file_from_reader(
        &self,
        orig_name: &str,
        reader: impl Read,
        expected_size: Option<u64>,
        expected_sha256: Option<&str>,
        note: &str,
        source_device: &str,
        pinned: bool,
        ttl_secs: Option<i64>,
    ) -> CoreResult<DropFile> {
        self.save_drop_file_from_reader_for_user(
            OWNER_USER_ID,
            orig_name,
            reader,
            expected_size,
            expected_sha256,
            note,
            source_device,
            pinned,
            ttl_secs,
            "private",
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_drop_file_from_reader_for_user(
        &self,
        owner_id: &str,
        orig_name: &str,
        reader: impl Read,
        expected_size: Option<u64>,
        expected_sha256: Option<&str>,
        note: &str,
        source_device: &str,
        pinned: bool,
        ttl_secs: Option<i64>,
        visibility: &str,
    ) -> CoreResult<DropFile> {
        let vis = validate_drop_visibility(visibility)?;
        if let Some(exp_sha) = expected_sha256 {
            validate_sha256(exp_sha)?;
        }

        let clean_name = sanitize_filename(orig_name);
        let id = Uuid::new_v4().to_string();
        fs::create_dir_all(self.drop_dir())?;
        let final_path = self.drop_file_path(&id)?;
        let tmp_path = self.drop_dir().join(format!(".{id}.enc.tmp"));

        let mut head_reader = HeadCaptureReader::new(reader, SNIFF_HEAD_BYTES);
        let enc_res = (|| -> CoreResult<(u64, String)> {
            let file = File::create(&tmp_path)?;
            let mut writer = BufWriter::new(file);
            let res = encrypt_reader_with_sha256(&self.storage_key(), &mut head_reader, &mut writer)?;
            let inner = writer.into_inner().map_err(|e| CoreError::Io(e.into_error()))?;
            inner.sync_all()?;
            Ok(res)
        })();

        let (actual_size, actual_sha) = match enc_res {
            Ok(r) => r,
            Err(e) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(e);
            }
        };

        if actual_size == 0 {
            let _ = fs::remove_file(&tmp_path);
            return Err(CoreError::InvalidInput("不能上传空文件".into()));
        }
        if let Some(exp_sz) = expected_size {
            if actual_size != exp_sz {
                let _ = fs::remove_file(&tmp_path);
                return Err(CoreError::InvalidInput(format!(
                    "上传文件大小校验失败：预期 {exp_sz} 字节，实际 {actual_size} 字节"
                )));
            }
        }
        if let Some(exp_sha) = expected_sha256 {
            if actual_sha != exp_sha {
                let _ = fs::remove_file(&tmp_path);
                return Err(CoreError::InvalidInput(format!(
                    "上传文件 SHA-256 校验失败：预期 {exp_sha}，实际 {actual_sha}"
                )));
            }
        }

        fs::rename(&tmp_path, &final_path)?;

        let mime = detect_mime(&clean_name, &head_reader.head);
        let is_image = SAFE_INLINE_IMAGE_MIMES.contains(&mime.as_str());
        if is_image && actual_size <= DROP_THUMB_MAX_BYTES {
            if let Ok(tp) = self.drop_thumb_path(&id) {
                let _ = generate_drop_thumb_if_safe(&self.storage_key(), &final_path, &tp);
            }
        }

        let now = Utc::now().timestamp_millis();
        let expires_at = if pinned {
            None
        } else {
            let effective_ttl = match ttl_secs {
                Some(s) if s > 0 => s,
                Some(_) => 0,
                None => DROP_DEFAULT_TTL_SECS,
            };
            if effective_ttl == 0 {
                None
            } else {
                Some(now + effective_ttl * 1000)
            }
        };

        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "INSERT INTO drop_files (id, orig_name, mime, is_image, size, sha256, note, source_device, pinned, expires_at, download_count, created_at, updated_at, owner_id, visibility)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?11, ?12, ?13)",
            params![
                &id,
                &clean_name,
                &mime,
                i64::from(is_image),
                actual_size as i64,
                &actual_sha,
                note.trim(),
                source_device.trim(),
                i64::from(pinned),
                expires_at,
                now,
                owner_id,
                vis,
            ],
        )?;

        self.get_drop_file_inner(db.conn(), &id)
    }

    /// 流式校验并落盘笔记附件（支持普通附件与客户端 E2EE 密文附件，配合分片上传避免 OOM）
    #[allow(clippy::too_many_arguments)]
    pub fn save_attachment_from_reader(
        &self,
        orig_name: &str,
        reader: impl Read,
        expected_size: Option<u64>,
        expected_sha256: Option<&str>,
        is_e2ee: bool,
        enc_nonce: Option<&str>,
        declared_mime: Option<&str>,
        declared_is_image: bool,
    ) -> CoreResult<AttachmentMeta> {
        self.save_attachment_from_reader_for_user(
            OWNER_USER_ID,
            orig_name,
            reader,
            expected_size,
            expected_sha256,
            is_e2ee,
            enc_nonce,
            declared_mime,
            declared_is_image,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_attachment_from_reader_for_user(
        &self,
        user_id: &str,
        orig_name: &str,
        reader: impl Read,
        expected_size: Option<u64>,
        expected_sha256: Option<&str>,
        is_e2ee: bool,
        enc_nonce: Option<&str>,
        declared_mime: Option<&str>,
        declared_is_image: bool,
    ) -> CoreResult<AttachmentMeta> {
        if let Some(exp_sha) = expected_sha256 {
            validate_sha256(exp_sha)?;
        }
        let clean_nonce = if is_e2ee {
            let raw = enc_nonce
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| CoreError::InvalidInput("E2EE 上传缺少 enc_nonce".into()))?;
            let decoded = hex::decode(raw)
                .map_err(|e| CoreError::InvalidInput(format!("enc_nonce 格式无效: {e}")))?;
            if decoded.len() != 12 {
                return Err(CoreError::InvalidInput("enc_nonce 必须为 12 字节 Hex".into()));
            }
            Some(raw.to_string())
        } else {
            None
        };

        let clean_name = sanitize_filename(orig_name);
        fs::create_dir_all(self.blobs.attachments_dir())?;
        let tmp_path = self
            .blobs
            .attachments_dir()
            .join(format!(".att_{}.tmp", Uuid::new_v4()));

        let mut head_reader = HeadCaptureReader::new(reader, SNIFF_HEAD_BYTES);
        let enc_res = (|| -> CoreResult<(u64, String)> {
            let file = File::create(&tmp_path)?;
            let mut writer = BufWriter::new(file);
            let res = encrypt_reader_with_sha256(&self.storage_key(), &mut head_reader, &mut writer)?;
            let inner = writer.into_inner().map_err(|e| CoreError::Io(e.into_error()))?;
            inner.sync_all()?;
            Ok(res)
        })();

        let (actual_size, actual_sha) = match enc_res {
            Ok(r) => r,
            Err(e) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(e);
            }
        };

        if actual_size == 0 {
            let _ = fs::remove_file(&tmp_path);
            return Err(CoreError::InvalidInput("不能上传空文件".into()));
        }
        if let Some(exp_sz) = expected_size {
            if actual_size != exp_sz {
                let _ = fs::remove_file(&tmp_path);
                return Err(CoreError::InvalidInput(format!(
                    "上传附件大小校验失败：预期 {exp_sz} 字节，实际 {actual_size} 字节"
                )));
            }
        }
        if let Some(exp_sha) = expected_sha256 {
            if actual_sha != exp_sha {
                let _ = fs::remove_file(&tmp_path);
                return Err(CoreError::InvalidInput(format!(
                    "上传附件 SHA-256 校验失败：预期 {exp_sha}，实际 {actual_sha}"
                )));
            }
        }

        let target_path = match self.blobs.attachment_path(&actual_sha) {
            Ok(p) => p,
            Err(e) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(e);
            }
        };
        if target_path.exists() {
            let _ = fs::remove_file(&tmp_path);
        } else {
            if let Some(parent) = target_path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::rename(&tmp_path, &target_path)?;
        }

        let (mime, is_image, width, height) = if is_e2ee {
            let m = declared_mime
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("application/octet-stream")
                .to_string();
            let img = declared_is_image && SAFE_INLINE_IMAGE_MIMES.contains(&m.as_str());
            (m, img, None, None)
        } else {
            let m = detect_mime(&clean_name, &head_reader.head);
            let img = SAFE_INLINE_IMAGE_MIMES.contains(&m.as_str());
            let mut dims = (None, None);
            if img && actual_size <= DROP_THUMB_MAX_BYTES {
                if let Ok(plain) = self.blobs.get(&actual_sha) {
                    if let Ok((w, h)) = self.process_inline_image(&actual_sha, &plain) {
                        dims = (Some(w), Some(h));
                    }
                }
            }
            (m, img, dims.0, dims.1)
        };

        let now = Utc::now().timestamp_millis();
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "INSERT OR IGNORE INTO attachments (sha256, orig_name, mime, is_image, e2ee, enc_nonce, size, w, h, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &actual_sha,
                &clean_name,
                &mime,
                i64::from(is_image),
                i64::from(is_e2ee),
                clean_nonce.as_deref(),
                actual_size as i64,
                width.map(i64::from),
                height.map(i64::from),
                now,
            ],
        )?;

        db.conn().execute(
            "INSERT OR IGNORE INTO attachment_owners (sha256, user_id, created_at) VALUES (?1, ?2, ?3)",
            params![&actual_sha, user_id, now],
        )?;

        self.get_attachment_meta_inner(db.conn(), &actual_sha)
    }

    /// 零重传直转：将已存在的非 E2EE 笔记附件流式复制到中转站（返回 DropFile 与是否复用已有条目）
    #[allow(clippy::too_many_arguments)]
    pub fn copy_attachment_to_drop(
        &self,
        sha256: &str,
        orig_name_override: Option<&str>,
        note: &str,
        source_device: &str,
        pinned: bool,
        ttl_secs: Option<i64>,
        max_bytes: u64,
    ) -> CoreResult<(DropFile, bool)> {
        self.copy_attachment_to_drop_for_user(
            OWNER_USER_ID,
            sha256,
            orig_name_override,
            note,
            source_device,
            pinned,
            ttl_secs,
            "private",
            max_bytes,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn copy_attachment_to_drop_for_user(
        &self,
        user_id: &str,
        sha256: &str,
        orig_name_override: Option<&str>,
        note: &str,
        source_device: &str,
        pinned: bool,
        ttl_secs: Option<i64>,
        visibility: &str,
        max_bytes: u64,
    ) -> CoreResult<(DropFile, bool)> {
        let vis = validate_drop_visibility(visibility)?;
        validate_sha256(sha256)?;
        if !self.can_user_access_attachment(user_id, sha256)? {
            return Err(CoreError::NotFound(format!("附件不存在: {sha256}")));
        }
        let att = self.get_attachment_meta(sha256)?;
        if att.e2ee {
            return Err(CoreError::InvalidInput(
                "端到端加密附件请由客户端解密后上传至中转站".into(),
            ));
        }
        if att.size <= 0 || (att.size as u64) > max_bytes {
            return Err(CoreError::InvalidInput(format!(
                "文件体积超出中转站上限（最大 {} MiB）",
                max_bytes / (1024 * 1024)
            )));
        }

        let final_name = orig_name_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(sanitize_filename)
            .unwrap_or_else(|| sanitize_filename(&att.orig_name));

        // 检查中转站是否已存在同 SHA-256、同名、同归属与可见性、仍在有效期内的文件，避免重复转存
        {
            let now = Utc::now().timestamp_millis();
            let db = self
                .db
                .lock()
                .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let sql = format!(
                "{DROP_SELECT_SQL}
                 WHERE d.sha256 = ?1
                   AND d.orig_name = ?2
                   AND (d.pinned = 1 OR d.expires_at IS NULL OR d.expires_at > ?3)
                   AND COALESCE(d.owner_id, 'owner') = ?4
                   AND COALESCE(d.visibility, 'private') = ?5
                 ORDER BY d.created_at DESC LIMIT 1"
            );
            let existing = db.conn().query_row(
                &sql,
                params![sha256, &final_name, now, user_id, vis],
                drop_file_from_row,
            );
            if let Ok(item) = existing {
                return Ok((item, true));
            }
        }

        let src_path = self.blobs.attachment_path(sha256)?;
        if !src_path.is_file() {
            return Err(CoreError::NotFound(format!("附件原始文件缺失: {sha256}")));
        }
        let dec_reader =
            DecryptingReader::new(&self.storage_key(), BufReader::new(File::open(&src_path)?))?;

        let created = self.save_drop_file_from_reader_for_user(
            user_id,
            &final_name,
            dec_reader,
            Some(att.size as u64),
            Some(sha256),
            note,
            source_device,
            pinned,
            ttl_secs,
            vis,
        )?;
        Ok((created, false))
    }

    /// 零重传直转：将中转站文件流式复制到笔记附件库（返回 AttachmentMeta 与是否秒传复用）
    pub fn copy_drop_to_attachment(
        &self,
        drop_id: &str,
        max_bytes: u64,
    ) -> CoreResult<(AttachmentMeta, bool)> {
        self.copy_drop_to_attachment_for_user(OWNER_USER_ID, drop_id, max_bytes)
    }

    pub fn copy_drop_to_attachment_for_user(
        &self,
        user_id: &str,
        drop_id: &str,
        max_bytes: u64,
    ) -> CoreResult<(AttachmentMeta, bool)> {
        let drop = self.get_drop_file_for_user(user_id, drop_id)?;
        let now = Utc::now().timestamp_millis();
        if !drop.pinned && drop.expires_at.is_some_and(|exp| exp <= now) {
            return Err(CoreError::NotFound("中转文件已过期".into()));
        }
        if drop.size <= 0 || (drop.size as u64) > max_bytes {
            return Err(CoreError::InvalidInput(format!(
                "文件体积超出笔记附件上限（最大 {} MiB）",
                max_bytes / (1024 * 1024)
            )));
        }

        if let Ok(existing) = self.get_attachment_meta(&drop.sha256) {
            if !existing.e2ee {
                if let Ok(p) = self.blobs.attachment_path(&drop.sha256) {
                    if p.is_file() {
                        self.register_attachment_owner(&existing.sha256, user_id)?;
                        return Ok((existing, true));
                    }
                }
            }
        }

        let src_path = self.drop_file_path(drop_id)?;
        if !src_path.is_file() {
            return Err(CoreError::NotFound("中转文件实体缺失".into()));
        }
        let dec_reader =
            DecryptingReader::new(&self.storage_key(), BufReader::new(File::open(&src_path)?))?;

        let att = self.save_attachment_from_reader_for_user(
            user_id,
            &drop.orig_name,
            dec_reader,
            Some(drop.size as u64),
            Some(&drop.sha256),
            false,
            None,
            None,
            false,
        )?;
        Ok((att, false))
    }

    pub(crate) fn get_drop_file_inner(
        &self,
        conn: &rusqlite::Connection,
        id: &str,
    ) -> CoreResult<DropFile> {
        let sql = format!("{DROP_SELECT_SQL} WHERE d.id = ?1");
        conn.query_row(&sql, params![id], drop_file_from_row)
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    CoreError::NotFound(format!("中转文件不存在: {id}"))
                }
                other => CoreError::Db(other),
            })
    }

    pub fn get_drop_file(&self, id: &str) -> CoreResult<DropFile> {
        validate_drop_id(id)?;
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        self.get_drop_file_inner(db.conn(), id)
    }

    pub fn get_drop_file_for_user(&self, user_id: &str, id: &str) -> CoreResult<DropFile> {
        let item = self.get_drop_file(id)?;
        if !can_view_drop(user_id, &item) {
            return Err(CoreError::NotFound(format!("中转文件不存在: {id}")));
        }
        Ok(item)
    }

    pub fn get_drop_thumb(&self, id: &str) -> CoreResult<Vec<u8>> {
        let thumb_path = self.drop_thumb_path(id)?;
        if !thumb_path.exists() {
            return Err(CoreError::NotFound("中转文件无缩略图".into()));
        }
        let f = File::open(&thumb_path)?;
        decrypt_stream(&self.storage_key(), BufReader::new(f))
    }

    pub fn list_drop_files(&self, q: Option<&str>, kind: Option<&str>) -> CoreResult<Vec<DropFile>> {
        self.list_drop_files_for_user(OWNER_USER_ID, q, kind, None)
    }

    pub fn list_drop_files_for_user(
        &self,
        user_id: &str,
        q: Option<&str>,
        kind: Option<&str>,
        scope: Option<&str>,
    ) -> CoreResult<Vec<DropFile>> {
        let now = Utc::now().timestamp_millis();
        let scope_clause = match scope.map(str::trim) {
            Some("mine") => "COALESCE(d.owner_id, 'owner') = ?2",
            Some("family") => "COALESCE(d.visibility, 'private') = 'family'",
            _ => "(COALESCE(d.owner_id, 'owner') = ?2 OR COALESCE(d.visibility, 'private') = 'family')",
        };
        let sql = format!(
            "{DROP_SELECT_SQL}
             WHERE (d.pinned = 1 OR d.expires_at IS NULL OR d.expires_at > ?1)
               AND {scope_clause}
             ORDER BY d.pinned DESC, d.created_at DESC"
        );
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let mut stmt = db.conn().prepare(&sql)?;
        let needle = q.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
        let kind_filter = kind.map(|s| s.trim()).filter(|s| !s.is_empty());

        let rows = stmt.query_map(params![now, user_id], drop_file_from_row)?;
        let mut out = Vec::new();
        for row in rows {
            let item = row?;
            if let Some(ref n) = needle {
                let name_hit = item.orig_name.to_ascii_lowercase().contains(n);
                let note_hit = item.note.to_ascii_lowercase().contains(n);
                let dev_hit = item.source_device.to_ascii_lowercase().contains(n);
                let owner_hit = item.owner_name.to_ascii_lowercase().contains(n);
                if !name_hit && !note_hit && !dev_hit && !owner_hit {
                    continue;
                }
            }
            if let Some(kf) = kind_filter {
                if !matches_drop_kind(&item.mime, item.is_image, kf) {
                    continue;
                }
            }
            out.push(item);
        }
        Ok(out)
    }

    pub fn update_drop_file(&self, id: &str, input: UpdateDropInput) -> CoreResult<DropFile> {
        self.update_drop_file_for_user(OWNER_USER_ID, true, id, input)
    }

    pub fn update_drop_file_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
        input: UpdateDropInput,
    ) -> CoreResult<DropFile> {
        validate_drop_id(id)?;
        let now = Utc::now().timestamp_millis();
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let existing = self.get_drop_file_inner(db.conn(), id)?;
        if !can_view_drop(user_id, &existing) {
            return Err(CoreError::NotFound(format!("中转文件不存在: {id}")));
        }
        if !can_modify_drop(user_id, is_owner, &existing) {
            return Err(CoreError::Forbidden("无权修改其他成员的共享中转文件".into()));
        }

        let next_vis = match input.visibility.as_deref() {
            Some(v) => {
                let validated = validate_drop_visibility(v)?.to_string();
                if existing.owner_id != user_id && validated == "private" {
                    return Err(CoreError::Forbidden("仅文件上传者本人可设为私密".into()));
                }
                validated
            }
            None => existing.visibility,
        };
        let next_name = input
            .orig_name
            .map(|n| sanitize_filename(&n))
            .unwrap_or(existing.orig_name);
        let next_note = input.note.map(|s| s.trim().to_string()).unwrap_or(existing.note);
        let next_pinned = input.pinned.unwrap_or(existing.pinned);
        let next_expires = if next_pinned {
            None
        } else if let Some(ttl) = input.ttl_secs {
            if ttl <= 0 {
                None
            } else {
                Some(now + ttl * 1000)
            }
        } else if existing.pinned && !next_pinned && existing.expires_at.is_none() {
            Some(now + DROP_DEFAULT_TTL_SECS * 1000)
        } else {
            existing.expires_at
        };

        db.conn().execute(
            "UPDATE drop_files
             SET orig_name = ?1, note = ?2, pinned = ?3, expires_at = ?4, visibility = ?5, updated_at = ?6
             WHERE id = ?7",
            params![
                &next_name,
                &next_note,
                i64::from(next_pinned),
                next_expires,
                &next_vis,
                now,
                id
            ],
        )?;
        self.get_drop_file_inner(db.conn(), id)
    }

    pub fn delete_drop_file(&self, id: &str) -> CoreResult<bool> {
        self.delete_drop_file_for_user(OWNER_USER_ID, true, id)
    }

    pub fn delete_drop_file_for_user(
        &self,
        user_id: &str,
        is_owner: bool,
        id: &str,
    ) -> CoreResult<bool> {
        validate_drop_id(id)?;
        let affected = {
            let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let existing = match self.get_drop_file_inner(db.conn(), id) {
                Ok(d) => d,
                Err(CoreError::NotFound(_)) => return Ok(false),
                Err(e) => return Err(e),
            };
            if !can_view_drop(user_id, &existing) {
                return Ok(false);
            }
            if !can_modify_drop(user_id, is_owner, &existing) {
                return Err(CoreError::Forbidden("仅上传者本人或空间管理员可删除此中转文件".into()));
            }
            db.conn().execute("DELETE FROM drop_files WHERE id = ?1", params![id])?
        };
        if let Ok(p) = self.drop_file_path(id) {
            let _ = fs::remove_file(p);
        }
        if let Ok(tp) = self.drop_thumb_path(id) {
            let _ = fs::remove_file(tp);
        }
        Ok(affected > 0)
    }

    pub fn increment_drop_download(&self, id: &str) -> CoreResult<()> {
        validate_drop_id(id)?;
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "UPDATE drop_files SET download_count = download_count + 1 WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    pub fn drop_stats(&self) -> CoreResult<DropStats> {
        self.drop_stats_for_user(OWNER_USER_ID)
    }

    pub fn drop_stats_for_user(&self, user_id: &str) -> CoreResult<DropStats> {
        let now = Utc::now().timestamp_millis();
        let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (total_count, total_bytes, pinned_count): (i64, i64, i64) = db.conn().query_row(
            "SELECT count(*), COALESCE(sum(size), 0), COALESCE(sum(CASE WHEN pinned = 1 THEN 1 ELSE 0 END), 0)
             FROM drop_files
             WHERE (pinned = 1 OR expires_at IS NULL OR expires_at > ?1)
               AND (COALESCE(owner_id, 'owner') = ?2 OR COALESCE(visibility, 'private') = 'family')",
            params![now, user_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let expired_pending_count: i64 = db.conn().query_row(
            "SELECT count(*) FROM drop_files
             WHERE pinned = 0 AND expires_at IS NOT NULL AND expires_at <= ?1
               AND (COALESCE(owner_id, 'owner') = ?2 OR COALESCE(visibility, 'private') = 'family')",
            params![now, user_id],
            |r| r.get(0),
        )?;
        Ok(DropStats {
            total_count,
            total_bytes,
            pinned_count,
            expired_pending_count,
        })
    }

    /// 清理所有已过期中转文件（数据库记录 + 物理密文 + 缩略图）及超过 24 小时的未完成分片上传目录
    pub fn purge_expired_drop_files(&self) -> CoreResult<usize> {
        let now = Utc::now().timestamp_millis();
        let expired_ids: Vec<String> = {
            let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let mut stmt = db.conn().prepare(
                "SELECT id FROM drop_files
                 WHERE pinned = 0 AND expires_at IS NOT NULL AND expires_at <= ?1",
            )?;
            let rows = stmt.query_map(params![now], |r| r.get::<_, String>(0))?;
            let mut ids = Vec::new();
            for r in rows {
                ids.push(r?);
            }
            if !ids.is_empty() {
                db.conn().execute(
                    "DELETE FROM drop_files
                     WHERE pinned = 0 AND expires_at IS NOT NULL AND expires_at <= ?1",
                    params![now],
                )?;
            }
            // 同时清理已过期或已撤销超过 7 天的分享记录
            let _ = db.conn().execute(
                "DELETE FROM drop_shares WHERE (revoked_at IS NOT NULL AND revoked_at < ?1) OR (expires_at IS NOT NULL AND expires_at < ?1)",
                params![now - 7 * 24 * 3600 * 1000],
            );
            ids
        };

        for id in &expired_ids {
            if let Ok(p) = self.drop_file_path(id) {
                let _ = fs::remove_file(p);
            }
            if let Ok(tp) = self.drop_thumb_path(id) {
                let _ = fs::remove_file(tp);
            }
        }

        // 清理超过 24 小时的孤儿分片上传临时目录
        let tmp_root = self.uploads_tmp_dir();
        if tmp_root.exists() {
            if let Ok(entries) = fs::read_dir(&tmp_root) {
                let cutoff = SystemTime::now()
                    .checked_sub(Duration::from_secs(24 * 3600))
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                for entry in entries.flatten() {
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_dir() {
                            if let Ok(mtime) = meta.modified() {
                                if mtime < cutoff {
                                    let _ = fs::remove_dir_all(entry.path());
                                }
                            }
                        }
                    }
                }
            }
        }

        Ok(expired_ids.len())
    }

    /// 深度校验所有笔记附件与中转站文件的静态 AEAD 标签、大小与 SHA-256 完整性
    pub fn verify_all_blobs(&self) -> CoreResult<BlobIntegrityReport> {
        let (attachments_list, drop_list) = {
            let db = self.db.lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let mut stmt_att = db
                .conn()
                .prepare("SELECT sha256, orig_name, size FROM attachments")?;
            let att_rows = stmt_att.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?;
            let mut atts = Vec::new();
            for r in att_rows {
                atts.push(r?);
            }

            let mut stmt_drop = db
                .conn()
                .prepare("SELECT id, orig_name, sha256, size FROM drop_files")?;
            let drop_rows = stmt_drop.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })?;
            let mut drops = Vec::new();
            for r in drop_rows {
                drops.push(r?);
            }
            (atts, drops)
        };

        let key = self.storage_key();
        let mut ok_count = 0usize;
        let mut failed = Vec::new();

        for (sha, name, size) in &attachments_list {
            let res = self
                .blobs
                .attachment_path(sha)
                .and_then(|p| verify_encrypted_file_sha256(&key, &p, sha, Some(*size as u64)));
            match res {
                Ok(_) => ok_count += 1,
                Err(e) => failed.push(BlobVerifyFailure {
                    scope: "attachment".into(),
                    id: sha.clone(),
                    orig_name: name.clone(),
                    reason: e.to_string(),
                }),
            }
        }

        for (id, name, sha, size) in &drop_list {
            let res = self
                .drop_file_path(id)
                .and_then(|p| verify_encrypted_file_sha256(&key, &p, sha, Some(*size as u64)));
            match res {
                Ok(_) => ok_count += 1,
                Err(e) => failed.push(BlobVerifyFailure {
                    scope: "drop".into(),
                    id: id.clone(),
                    orig_name: name.clone(),
                    reason: e.to_string(),
                }),
            }
        }

        Ok(BlobIntegrityReport {
            checked_at: Utc::now().timestamp_millis(),
            attachments_checked: attachments_list.len(),
            drop_files_checked: drop_list.len(),
            ok_count,
            failed,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blob::compute_sha256_hex;

    #[test]
    fn drop_file_lifecycle_integrity_check_and_tamper_detection() {
        let dir = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        let payload: Vec<u8> = (0..(150 * 1024 + 77)).map(|i| (i % 233) as u8).collect();
        let sha = compute_sha256_hex(&payload);

        // 1. 故意传错预期 SHA-256 必须拒收且不留垃圾文件
        let bad = core.save_drop_file_from_reader(
            "archive.tar.gz",
            Cursor::new(&payload),
            Some(payload.len() as u64),
            Some(&"0".repeat(64)),
            "",
            "Mac",
            false,
            None,
        );
        assert!(bad.is_err());
        assert!(core.list_drop_files(None, None).unwrap().is_empty());

        // 2. 正确上传中转文件与附件，全量深度校验全部通过
        let saved = core
            .save_drop_file_from_reader(
                "archive.tar.gz",
                Cursor::new(&payload),
                Some(payload.len() as u64),
                Some(&sha),
                "测试大文件",
                "MacBook",
                false,
                Some(3600),
            )
            .unwrap();
        assert_eq!(saved.sha256, sha);
        assert_eq!(saved.size, payload.len() as i64);

        let att_bytes = b"hello note attachment bytes";
        let att_sha = compute_sha256_hex(att_bytes);
        let att = core
            .save_attachment_from_reader(
                "doc.txt",
                Cursor::new(att_bytes),
                Some(att_bytes.len() as u64),
                Some(&att_sha),
                false,
                None,
                None,
                false,
            )
            .unwrap();
        assert_eq!(att.sha256, att_sha);

        let report_ok = core.verify_all_blobs().unwrap();
        assert_eq!(report_ok.attachments_checked, 1);
        assert_eq!(report_ok.drop_files_checked, 1);
        assert_eq!(report_ok.ok_count, 2);
        assert!(report_ok.failed.is_empty());

        // 3. 篡改中转站磁盘密文 1 字节，深度校验准确报告失败
        let enc_path = core.drop_file_path(&saved.id).unwrap();
        let mut raw_enc = fs::read(&enc_path).unwrap();
        raw_enc[30] ^= 0xff;
        fs::write(&enc_path, &raw_enc).unwrap();

        let report_bad = core.verify_all_blobs().unwrap();
        assert_eq!(report_bad.ok_count, 1);
        assert_eq!(report_bad.failed.len(), 1);
        assert_eq!(report_bad.failed[0].scope, "drop");
        assert_eq!(report_bad.failed[0].id, saved.id);

        // 4. 删除中转文件应同步清理磁盘文件
        assert!(core.delete_drop_file(&saved.id).unwrap());
        assert!(!enc_path.exists());
    }

    #[test]
    fn bidirectional_copy_between_attachment_and_drop_keeps_independent_lifecycles() {
        let dir = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();

        // 1. 普通附件直转到中转站（默认 7 天过期 + 防重复转存）
        let bin_payload: Vec<u8> = (0..(90 * 1024 + 13)).map(|i| ((i * 7) % 251) as u8).collect();
        let bin_sha = compute_sha256_hex(&bin_payload);
        let att = core
            .save_attachment_from_reader(
                "design.bin",
                Cursor::new(&bin_payload),
                Some(bin_payload.len() as u64),
                Some(&bin_sha),
                false,
                None,
                None,
                false,
            )
            .unwrap();

        let (d1, dup1) = core
            .copy_attachment_to_drop(
                &att.sha256,
                None,
                "来自笔记《设计》",
                "MacBook",
                false,
                None,
                10 * 1024 * 1024,
            )
            .unwrap();
        assert!(!dup1);
        assert_eq!(d1.sha256, bin_sha);
        assert_eq!(d1.orig_name, "design.bin");
        assert!(!d1.pinned);
        assert!(d1.expires_at.is_some());

        let (d2, dup2) = core
            .copy_attachment_to_drop(
                &att.sha256,
                None,
                "重复请求",
                "MacBook",
                false,
                None,
                10 * 1024 * 1024,
            )
            .unwrap();
        assert!(dup2);
        assert_eq!(d2.id, d1.id);

        // E2EE 附件禁止服务端直接转存
        let e2ee_att = core
            .save_e2ee_attachment("secret.png", "image/png", true, &"ab".repeat(12), b"cipher")
            .unwrap();
        assert!(core
            .copy_attachment_to_drop(
                &e2ee_att.sha256,
                None,
                "",
                "Mac",
                false,
                None,
                10 * 1024 * 1024,
            )
            .is_err());

        // 2. 中转站文件（非图片）直转到笔记附件，并验证二次复用及删中转站不影响笔记附件
        let drop_payload: Vec<u8> = (0..(130 * 1024 + 9)).map(|i| ((i * 19) % 241) as u8).collect();
        let drop_sha = compute_sha256_hex(&drop_payload);
        let drop_item = core
            .save_drop_file_from_reader(
                "report.pdf",
                Cursor::new(&drop_payload),
                Some(drop_payload.len() as u64),
                Some(&drop_sha),
                "",
                "iPhone",
                false,
                None,
            )
            .unwrap();

        let (promoted1, reused1) = core
            .copy_drop_to_attachment(&drop_item.id, 10 * 1024 * 1024)
            .unwrap();
        assert!(!reused1);
        assert_eq!(promoted1.sha256, drop_sha);
        assert_eq!(promoted1.orig_name, "report.pdf");

        let (promoted2, reused2) = core
            .copy_drop_to_attachment(&drop_item.id, 10 * 1024 * 1024)
            .unwrap();
        assert!(reused2);
        assert_eq!(promoted2.sha256, promoted1.sha256);

        // 删除中转站文件后，笔记附件依然完好可读
        assert!(core.delete_drop_file(&drop_item.id).unwrap());
        let (_meta, bytes, _) = core.read_attachment(&promoted1.sha256, None).unwrap();
        assert_eq!(bytes, drop_payload);
    }
}
