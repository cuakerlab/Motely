use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use rand::RngCore;
use sha2::{Digest, Sha256};

use crate::model::{CoreError, CoreResult};

/// 附件落盘分块加密参数（64 KiB 明文分块）
const MAGIC: &[u8; 5] = b"MTLY1";
const CHUNK_SIZE: usize = 64 * 1024;
const PREFIX_LEN: usize = 8;
const TAG_LEN: usize = 16;

pub const STREAM_HEADER_LEN: usize = MAGIC.len() + PREFIX_LEN;
pub const STREAM_CHUNK_SIZE: usize = CHUNK_SIZE;
pub const STREAM_ENC_CHUNK_SIZE: usize = CHUNK_SIZE + TAG_LEN;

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

/// 边读边解密的流式 Reader（供加密文件间零内存囤积流式直转使用）
pub struct DecryptingReader<R: Read> {
    inner: R,
    cipher: Aes256Gcm,
    prefix: [u8; PREFIX_LEN],
    chunk_idx: u32,
    cur_enc: Vec<u8>,
    plain_buf: Vec<u8>,
    plain_pos: usize,
    finished: bool,
}

impl<R: Read> DecryptingReader<R> {
    pub fn new(key: &StorageKey, mut inner: R) -> CoreResult<Self> {
        let cipher = Aes256Gcm::new_from_slice(key.as_bytes())
            .map_err(|e| CoreError::Crypto(format!("初始化 AES-GCM 失败: {e}")))?;

        let mut header = [0u8; STREAM_HEADER_LEN];
        inner
            .read_exact(&mut header)
            .map_err(|e| CoreError::Crypto(format!("读取加密头失败: {e}")))?;
        if &header[..MAGIC.len()] != MAGIC {
            return Err(CoreError::Crypto("加密文件魔数不匹配".into()));
        }
        let mut prefix = [0u8; PREFIX_LEN];
        prefix.copy_from_slice(&header[MAGIC.len()..]);

        let mut first_enc = vec![0u8; STREAM_ENC_CHUNK_SIZE];
        let first_len = read_up_to(&mut inner, &mut first_enc)?;
        if first_len == 0 {
            return Err(CoreError::Crypto("加密流缺少终结块".into()));
        }
        first_enc.truncate(first_len);

        Ok(Self {
            inner,
            cipher,
            prefix,
            chunk_idx: 0,
            cur_enc: first_enc,
            plain_buf: Vec::new(),
            plain_pos: 0,
            finished: false,
        })
    }
}

impl<R: Read> Read for DecryptingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            if self.plain_pos < self.plain_buf.len() {
                let avail = &self.plain_buf[self.plain_pos..];
                let take = avail.len().min(buf.len());
                buf[..take].copy_from_slice(&avail[..take]);
                self.plain_pos += take;
                return Ok(take);
            }
            if self.finished {
                return Ok(0);
            }

            let mut next_enc = vec![0u8; STREAM_ENC_CHUNK_SIZE];
            let next_len = read_up_to(&mut self.inner, &mut next_enc)?;
            let is_final = next_len == 0;
            let nonce_bytes = chunk_nonce(&self.prefix, self.chunk_idx);
            let aad = chunk_aad(self.chunk_idx, is_final);

            let pt = self
                .cipher
                .decrypt(
                    Nonce::from_slice(&nonce_bytes),
                    Payload {
                        msg: &self.cur_enc,
                        aad: &aad,
                    },
                )
                .map_err(|e| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("分块解密或完整性校验失败: {e}"),
                    )
                })?;

            self.plain_buf = pt;
            self.plain_pos = 0;
            self.finished = is_final;
            if !is_final {
                self.chunk_idx = self.chunk_idx.checked_add(1).ok_or_else(|| {
                    std::io::Error::new(std::io::ErrorKind::InvalidData, "分块序号溢出")
                })?;
                next_enc.truncate(next_len);
                self.cur_enc = next_enc;
            } else {
                self.cur_enc.clear();
            }
        }
    }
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

/// 根据 MTLY1 密文总字节数反推明文大小与密文分块总数
pub fn encrypted_plaintext_len(enc_file_len: u64) -> CoreResult<u64> {
    let header_len = STREAM_HEADER_LEN as u64;
    let tag_len = TAG_LEN as u64;
    let enc_chunk = STREAM_ENC_CHUNK_SIZE as u64;
    let plain_chunk = STREAM_CHUNK_SIZE as u64;

    if enc_file_len < header_len + tag_len {
        return Err(CoreError::Crypto("加密文件过短或头部损坏".into()));
    }
    let body = enc_file_len - header_len;
    if body == tag_len {
        return Ok(0);
    }
    let full_chunks = body / enc_chunk;
    let rem = body % enc_chunk;
    if rem == 0 {
        return Ok(full_chunks * plain_chunk);
    }
    if rem < tag_len {
        return Err(CoreError::Crypto("加密文件末尾截断".into()));
    }
    Ok(full_chunks * plain_chunk + (rem - tag_len))
}

struct Sha256CountingReader<R: Read> {
    inner: R,
    hasher: Sha256,
    total: u64,
}

impl<R: Read> Read for Sha256CountingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n > 0 {
            self.hasher.update(&buf[..n]);
            self.total += n as u64;
        }
        Ok(n)
    }
}

struct Sha256CountingWriter {
    hasher: Sha256,
    total: u64,
}

impl Write for Sha256CountingWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.hasher.update(buf);
        self.total += buf.len() as u64;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// 单趟流式计算明文 SHA-256 与总字节数，并按 MTLY1 分块加密写入目标 Writer
pub fn encrypt_reader_with_sha256(
    key: &StorageKey,
    reader: impl Read,
    writer: impl Write,
) -> CoreResult<(u64, String)> {
    let mut wrapped = Sha256CountingReader {
        inner: reader,
        hasher: Sha256::new(),
        total: 0,
    };
    encrypt_stream(key, &mut wrapped, writer)?;
    let sha = hex::encode(wrapped.hasher.finalize());
    Ok((wrapped.total, sha))
}

/// 按明文字节闭区间 [start, end_inclusive] 执行 O(1) seek 流式解密并校验每块 AEAD Tag
pub fn decrypt_range_to_writer(
    key: &StorageKey,
    reader: &mut (impl Read + Seek),
    enc_file_len: u64,
    start: u64,
    end_inclusive: u64,
    mut writer: impl Write,
) -> CoreResult<u64> {
    let total_plain = encrypted_plaintext_len(enc_file_len)?;
    if total_plain == 0 {
        return Err(CoreError::InvalidInput("空文件不支持非空字节范围读取".into()));
    }
    if start > end_inclusive || end_inclusive >= total_plain {
        return Err(CoreError::InvalidInput("请求的 Range 越界".into()));
    }

    let cipher = Aes256Gcm::new_from_slice(key.as_bytes())
        .map_err(|e| CoreError::Crypto(format!("初始化 AES-GCM 失败: {e}")))?;

    reader.seek(SeekFrom::Start(0))?;
    let mut header = [0u8; STREAM_HEADER_LEN];
    reader
        .read_exact(&mut header)
        .map_err(|e| CoreError::Crypto(format!("读取加密头失败: {e}")))?;
    if &header[..MAGIC.len()] != MAGIC {
        return Err(CoreError::Crypto("加密文件魔数不匹配".into()));
    }
    let mut prefix = [0u8; PREFIX_LEN];
    prefix.copy_from_slice(&header[MAGIC.len()..]);

    let plain_chunk = STREAM_CHUNK_SIZE as u64;
    let enc_chunk = STREAM_ENC_CHUNK_SIZE as u64;
    let total_chunks = ((total_plain + plain_chunk - 1) / plain_chunk) as u32;
    let first_chunk = (start / plain_chunk) as u32;
    let last_chunk = (end_inclusive / plain_chunk) as u32;

    let seek_pos = STREAM_HEADER_LEN as u64 + first_chunk as u64 * enc_chunk;
    reader.seek(SeekFrom::Start(seek_pos))?;

    let mut written: u64 = 0;
    let mut buf = vec![0u8; STREAM_ENC_CHUNK_SIZE];
    for chunk_idx in first_chunk..=last_chunk {
        let is_final = chunk_idx == total_chunks - 1;
        let expected_plain_len = if is_final {
            let rem = total_plain % plain_chunk;
            if rem == 0 {
                plain_chunk as usize
            } else {
                rem as usize
            }
        } else {
            STREAM_CHUNK_SIZE
        };
        let expected_enc_len = expected_plain_len + TAG_LEN;
        reader
            .read_exact(&mut buf[..expected_enc_len])
            .map_err(|e| CoreError::Crypto(format!("读取加密分块失败: {e}")))?;

        let nonce_bytes = chunk_nonce(&prefix, chunk_idx);
        let aad = chunk_aad(chunk_idx, is_final);
        let pt = cipher
            .decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &buf[..expected_enc_len],
                    aad: &aad,
                },
            )
            .map_err(|e| CoreError::Crypto(format!("分块解密或完整性校验失败: {e}")))?;

        let chunk_plain_start = chunk_idx as u64 * plain_chunk;
        let slice_start = if chunk_idx == first_chunk {
            (start - chunk_plain_start) as usize
        } else {
            0
        };
        let slice_end_excl = if chunk_idx == last_chunk {
            (end_inclusive - chunk_plain_start + 1) as usize
        } else {
            pt.len()
        };
        let slice = &pt[slice_start..slice_end_excl];
        writer.write_all(slice)?;
        written += slice.len() as u64;
    }

    Ok(written)
}

/// 零内存囤积流式解密磁盘加密文件，并严格核对明文 SHA-256 与预期字节数
pub fn verify_encrypted_file_sha256(
    key: &StorageKey,
    path: &Path,
    expected_sha256: &str,
    expected_size: Option<u64>,
) -> CoreResult<u64> {
    let file = fs::File::open(path)?;
    let mut verifier = Sha256CountingWriter {
        hasher: Sha256::new(),
        total: 0,
    };
    decrypt_stream_to_writer(key, std::io::BufReader::new(file), &mut verifier)?;
    if let Some(exp_sz) = expected_size {
        if verifier.total != exp_sz {
            return Err(CoreError::Crypto(format!(
                "文件字节数不匹配：预期 {exp_sz}，实际 {}",
                verifier.total
            )));
        }
    }
    let actual_sha = hex::encode(verifier.hasher.finalize());
    if actual_sha != expected_sha256 {
        return Err(CoreError::Crypto(format!(
            "文件 SHA-256 不匹配：预期 {expected_sha256}，实际 {actual_sha}"
        )));
    }
    Ok(verifier.total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn stream_encrypt_sha256_and_range_decrypt_work() {
        let key = StorageKey::generate();
        let dir = std::env::temp_dir().join(format!("motely_crypto_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        // 1. 空文件
        let empty_path = dir.join("empty.enc");
        let (sz0, sha0) = {
            let f = fs::File::create(&empty_path).unwrap();
            encrypt_reader_with_sha256(&key, Cursor::new(Vec::<u8>::new()), f).unwrap()
        };
        assert_eq!(sz0, 0);
        let enc_len0 = fs::metadata(&empty_path).unwrap().len();
        assert_eq!(encrypted_plaintext_len(enc_len0).unwrap(), 0);
        assert_eq!(verify_encrypted_file_sha256(&key, &empty_path, &sha0, Some(0)).unwrap(), 0);

        // 2. 跨多块文件（~200 KiB）
        let plain: Vec<u8> = (0..(200 * 1024 + 137)).map(|i| ((i * 31) % 251) as u8).collect();
        let multi_path = dir.join("multi.enc");
        let (sz, sha) = {
            let f = fs::File::create(&multi_path).unwrap();
            encrypt_reader_with_sha256(&key, Cursor::new(&plain), f).unwrap()
        };
        assert_eq!(sz, plain.len() as u64);
        let enc_len = fs::metadata(&multi_path).unwrap().len();
        assert_eq!(encrypted_plaintext_len(enc_len).unwrap(), sz);
        assert_eq!(verify_encrypted_file_sha256(&key, &multi_path, &sha, Some(sz)).unwrap(), sz);

        // 跨块随机 Range（跨越第 0、1、2 块边界）
        let start = 65_500u64;
        let end = 132_000u64;
        let mut out = Vec::new();
        let mut rf = fs::File::open(&multi_path).unwrap();
        let written = decrypt_range_to_writer(&key, &mut rf, enc_len, start, end, &mut out).unwrap();
        assert_eq!(written, end - start + 1);
        assert_eq!(out, &plain[start as usize..=end as usize]);

        // 末尾局部读取
        let tail_start = sz - 500;
        let tail_end = sz - 1;
        let mut tail_out = Vec::new();
        let written_tail = decrypt_range_to_writer(&key, &mut rf, enc_len, tail_start, tail_end, &mut tail_out).unwrap();
        assert_eq!(written_tail, 500);
        assert_eq!(tail_out, &plain[tail_start as usize..=tail_end as usize]);

        // 篡改密文 1 字节必然导致 AEAD 校验失败
        let mut corrupted = fs::read(&multi_path).unwrap();
        let idx = corrupted.len() / 2;
        corrupted[idx] ^= 0x01;
        fs::write(&multi_path, &corrupted).unwrap();
        assert!(verify_encrypted_file_sha256(&key, &multi_path, &sha, Some(sz)).is_err());

        // 截断文件报错
        assert!(encrypted_plaintext_len(enc_len - 20).is_ok()); // 中间块减少20字节仍处于 rem 计算，但解密 AEAD 必失败
        assert!(encrypted_plaintext_len(10).is_err());

        // DecryptingReader 针对空文件与大文件的流式解密
        let mut r_empty = DecryptingReader::new(&key, fs::File::open(&empty_path).unwrap()).unwrap();
        let mut out_empty = Vec::new();
        r_empty.read_to_end(&mut out_empty).unwrap();
        assert!(out_empty.is_empty());

        let mut dec_corrupted = DecryptingReader::new(&key, fs::File::open(&multi_path).unwrap()).unwrap();
        let mut tmp_buf = Vec::new();
        assert!(dec_corrupted.read_to_end(&mut tmp_buf).is_err());

        // 重新加密多块文件验证 DecryptingReader 分块读取逐字节一致
        let good_multi_path = dir.join("multi_good.enc");
        {
            let f = fs::File::create(&good_multi_path).unwrap();
            encrypt_reader_with_sha256(&key, Cursor::new(&plain), f).unwrap();
        }
        let mut r_good = DecryptingReader::new(&key, fs::File::open(&good_multi_path).unwrap()).unwrap();
        let mut out_good = Vec::new();
        let mut small_chunk = [0u8; 4096];
        loop {
            let n = r_good.read(&mut small_chunk).unwrap();
            if n == 0 {
                break;
            }
            out_good.extend_from_slice(&small_chunk[..n]);
        }
        assert_eq!(out_good, plain);

        let _ = fs::remove_dir_all(&dir);
    }
}
