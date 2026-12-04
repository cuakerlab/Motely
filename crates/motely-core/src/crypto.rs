use std::fs;
use std::io::{Read, Write};
use std::path::Path;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use rand::RngCore;

use crate::model::{CoreError, CoreResult};

/// 附件落盘分块加密参数（64 KiB 明文分块）
const MAGIC: &[u8; 5] = b"MTLY1";
const CHUNK_SIZE: usize = 64 * 1024;
const PREFIX_LEN: usize = 8;
const TAG_LEN: usize = 16;

/// 服务端静态落盘存储密钥（独立于数据库，用于 SQLCipher 与附件流式加密）
#[derive(Clone)]
pub struct StorageKey([u8; 32]);

impl StorageKey {
    pub fn generate() -> Self {
        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        Self(key)
    }

    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub fn from_hex(s: &str) -> CoreResult<Self> {
        let bytes = hex::decode(s.trim())
            .map_err(|e| CoreError::Crypto(format!("存储密钥 hex 格式无效: {e}")))?;
        if bytes.len() != 32 {
            return Err(CoreError::Crypto(format!(
                "存储密钥长度必须为 32 字节（64 位 hex），当前为 {} 字节",
                bytes.len()
            )));
        }
        let mut arr = [0u8; 32];
        arr.copy_from_slice(&bytes);
        Ok(Self(arr))
    }

    pub fn to_hex(&self) -> String {
        hex::encode(self.0)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    /// 从密钥文件读取，若不存在则自动生成并设置 0600 权限
    pub fn load_or_create_file(path: &Path) -> CoreResult<Self> {
        if path.exists() {
            let content = fs::read_to_string(path)?;
            return Self::from_hex(&content);
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let key = Self::generate();
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(path)?;
        file.write_all(key.to_hex().as_bytes())?;
        file.write_all(b"\n")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
        Ok(key)
    }

    /// 原子保存密钥到文件并设置 0600 权限
    pub fn save_to_file_atomic(&self, path: &Path) -> CoreResult<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
        {
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&tmp)?;
            file.write_all(self.to_hex().as_bytes())?;
            file.write_all(b"\n")?;
            file.sync_all()?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(&tmp, path)?;
        Ok(())
    }
}

/// 生成分块 nonce: 8 字节随机前缀 + 4 字节大端块序号
fn chunk_nonce(prefix: &[u8; PREFIX_LEN], chunk_idx: u32) -> [u8; 12] {
    let mut nonce = [0u8; 12];
    nonce[..PREFIX_LEN].copy_from_slice(prefix);
    nonce[PREFIX_LEN..].copy_from_slice(&chunk_idx.to_be_bytes());
    nonce
}

/// 构建分块 AAD（chunk_idx || is_final）以防止重排、截断或跨块替换
fn chunk_aad(chunk_idx: u32, is_final: bool) -> [u8; 5] {
    let mut aad = [0u8; 5];
    aad[..4].copy_from_slice(&chunk_idx.to_be_bytes());
    aad[4] = u8::from(is_final);
    aad
}

/// 将明文按 64 KiB 分块进行 AES-256-GCM 加密写入目标 Writer
pub fn encrypt_stream(
    key: &StorageKey,
    mut reader: impl Read,
    mut writer: impl Write,
) -> CoreResult<()> {
    let cipher = Aes256Gcm::new_from_slice(key.as_bytes())
        .map_err(|e| CoreError::Crypto(format!("初始化 AES-GCM 失败: {e}")))?;

    let mut prefix = [0u8; PREFIX_LEN];
    rand::thread_rng().fill_bytes(&mut prefix);
    writer.write_all(MAGIC)?;
    writer.write_all(&prefix)?;

    let mut buf = vec![0u8; CHUNK_SIZE];
    let mut chunk_idx: u32 = 0;

    // 预读一块以准确识别最后一块（空文件也会写出 1 个终结块）
    let mut cur_len = read_up_to(&mut reader, &mut buf)?;
    loop {
        let mut next_buf = vec![0u8; CHUNK_SIZE];
        let next_len = if cur_len == 0 {
            0
        } else {
            read_up_to(&mut reader, &mut next_buf)?
        };
        let is_final = next_len == 0;
        let nonce_bytes = chunk_nonce(&prefix, chunk_idx);
        let aad = chunk_aad(chunk_idx, is_final);
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &buf[..cur_len],
                    aad: &aad,
                },
            )
            .map_err(|e| CoreError::Crypto(format!("分块加密失败: {e}")))?;
        writer.write_all(&ct)?;

        if is_final {
            break;
        }
        chunk_idx = chunk_idx
            .checked_add(1)
            .ok_or_else(|| CoreError::Crypto("文件过大，超出分块序号上限".into()))?;
        buf = next_buf;
        cur_len = next_len;
    }
    Ok(())
}

/// 从加密流读取并解密还原全部明文字节
pub fn decrypt_stream(key: &StorageKey, reader: impl Read) -> CoreResult<Vec<u8>> {
    let mut out = Vec::new();
    decrypt_stream_to_writer(key, reader, &mut out)?;
    Ok(out)
}

/// 从加密流读取并流式解密写入目标 Writer（避免大文件占用过多内存）
pub fn decrypt_stream_to_writer(
    key: &StorageKey,
    mut reader: impl Read,
    mut writer: impl Write,
) -> CoreResult<()> {
    let cipher = Aes256Gcm::new_from_slice(key.as_bytes())
        .map_err(|e| CoreError::Crypto(format!("初始化 AES-GCM 失败: {e}")))?;

    let mut header = [0u8; MAGIC.len() + PREFIX_LEN];
    reader
        .read_exact(&mut header)
        .map_err(|e| CoreError::Crypto(format!("读取加密头失败: {e}")))?;
    if &header[..MAGIC.len()] != MAGIC {
        return Err(CoreError::Crypto("加密文件魔数不匹配".into()));
    }
    let mut prefix = [0u8; PREFIX_LEN];
    prefix.copy_from_slice(&header[MAGIC.len()..]);

    let enc_chunk_cap = CHUNK_SIZE + TAG_LEN;
    let mut chunk_idx: u32 = 0;
    let mut buf = vec![0u8; enc_chunk_cap];

    let mut cur_len = read_up_to(&mut reader, &mut buf)?;
    if cur_len == 0 {
        return Err(CoreError::Crypto("加密流缺少终结块".into()));
    }

    loop {
        let mut next_buf = vec![0u8; enc_chunk_cap];
        let next_len = read_up_to(&mut reader, &mut next_buf)?;
        let is_final = next_len == 0;
        let nonce_bytes = chunk_nonce(&prefix, chunk_idx);
        let aad = chunk_aad(chunk_idx, is_final);

        let pt = cipher
            .decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &buf[..cur_len],
                    aad: &aad,
                },
            )
            .map_err(|e| CoreError::Crypto(format!("分块解密或完整性校验失败: {e}")))?;
        writer.write_all(&pt)?;

        if is_final {
            break;
        }
        chunk_idx = chunk_idx
            .checked_add(1)
            .ok_or_else(|| CoreError::Crypto("分块序号溢出".into()))?;
        buf = next_buf;
        cur_len = next_len;
    }

    Ok(())
}

fn read_up_to(reader: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        let n = reader.read(&mut buf[total..])?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}
