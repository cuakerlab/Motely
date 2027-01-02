use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Cursor};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use sha2::{Digest, Sha256};

use crate::crypto::{decrypt_stream, encrypt_stream, StorageKey};
use crate::model::{CoreError, CoreResult};

/// 附件与大对象存储抽象，未来可平滑替换为 S3/R2/MinIO
pub trait BlobStore: Send + Sync {
    fn put(&self, sha256: &str, bytes: &[u8]) -> CoreResult<()>;
    fn get(&self, sha256: &str) -> CoreResult<Vec<u8>>;
    fn delete(&self, sha256: &str) -> CoreResult<()>;
    fn exists(&self, sha256: &str) -> CoreResult<bool>;
}

/// 校验严格的 64 位小写 hex sha256，防止路径穿越
pub fn validate_sha256(s: &str) -> CoreResult<()> {
    if s.len() != 64 || !s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(CoreError::InvalidInput("无效的 SHA-256 标识符".into()));
    }
    Ok(())
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// 本地落盘静态加密存储（两级哈希分桶 + 独立缩略图缓存）
#[derive(Clone)]
pub struct LocalEncryptedBlobStore {
    attachments_dir: PathBuf,
    thumbs_dir: PathBuf,
    key: Arc<RwLock<StorageKey>>,
}

impl LocalEncryptedBlobStore {
    pub fn new(data_dir: &Path, key: StorageKey) -> CoreResult<Self> {
        let attachments_dir = data_dir.join("attachments");
        let thumbs_dir = data_dir.join("cache").join("thumbs");
        fs::create_dir_all(&attachments_dir)?;
        fs::create_dir_all(&thumbs_dir)?;
        Ok(Self {
            attachments_dir,
            thumbs_dir,
            key: Arc::new(RwLock::new(key)),
        })
    }

    pub fn bucket_path(base: &Path, sha256: &str, suffix: &str) -> CoreResult<PathBuf> {
        validate_sha256(sha256)?;
        Ok(base
            .join(&sha256[0..2])
            .join(&sha256[2..4])
            .join(format!("{sha256}{suffix}")))
    }

    pub fn attachment_path(&self, sha256: &str) -> CoreResult<PathBuf> {
        Self::bucket_path(&self.attachments_dir, sha256, "")
    }

    pub fn thumb_path(&self, sha256: &str, width: u32) -> CoreResult<PathBuf> {
        Self::bucket_path(&self.thumbs_dir, sha256, &format!("_{width}.webp"))
    }

    pub fn put_thumb(&self, sha256: &str, width: u32, bytes: &[u8]) -> CoreResult<()> {
        let path = self.thumb_path(sha256, width)?;
        let key = self.key();
        write_encrypted_atomic(&key, &path, bytes)
    }

    pub fn get_thumb(&self, sha256: &str, width: u32) -> CoreResult<Vec<u8>> {
        let path = self.thumb_path(sha256, width)?;
        if !path.exists() {
            return Err(CoreError::NotFound(format!("缩略图不存在: {sha256}_{width}")));
        }
        let file = File::open(path)?;
        let key = self.key();
        decrypt_stream(&key, BufReader::new(file))
    }

    pub fn attachments_dir(&self) -> &Path {
        &self.attachments_dir
    }

    pub fn thumbs_dir(&self) -> &Path {
        &self.thumbs_dir
    }

    pub fn key(&self) -> StorageKey {
        self.key.read().unwrap().clone()
    }

    pub fn replace_key(&self, new_key: StorageKey) {
        *self.key.write().unwrap() = new_key;
    }
}

impl BlobStore for LocalEncryptedBlobStore {
    fn put(&self, sha256: &str, bytes: &[u8]) -> CoreResult<()> {
        let path = self.attachment_path(sha256)?;
        if path.exists() {
            return Ok(());
        }
        let key = self.key();
        write_encrypted_atomic(&key, &path, bytes)
    }

    fn get(&self, sha256: &str) -> CoreResult<Vec<u8>> {
        let path = self.attachment_path(sha256)?;
        if !path.exists() {
            return Err(CoreError::NotFound(format!("附件不存在: {sha256}")));
        }
        let file = File::open(path)?;
        let key = self.key();
        decrypt_stream(&key, BufReader::new(file))
    }

    fn delete(&self, sha256: &str) -> CoreResult<()> {
        let path = self.attachment_path(sha256)?;
        if path.exists() {
            fs::remove_file(path)?;
        }
        for w in [256u32, 1200u32] {
            let t = self.thumb_path(sha256, w)?;
            if t.exists() {
                let _ = fs::remove_file(t);
            }
        }
        Ok(())
    }

    fn exists(&self, sha256: &str) -> CoreResult<bool> {
        Ok(self.attachment_path(sha256)?.exists())
    }
}

fn write_encrypted_atomic(key: &StorageKey, target: &Path, bytes: &[u8]) -> CoreResult<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = target.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
    {
        let file = File::create(&tmp)?;
        let mut writer = BufWriter::new(file);
        encrypt_stream(key, Cursor::new(bytes), &mut writer)?;
        use std::io::Write;
        writer.flush()?;
    }
    fs::rename(&tmp, target)?;
    Ok(())
}
