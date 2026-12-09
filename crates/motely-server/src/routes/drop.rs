use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::extract::{Extension, Multipart, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use bytes::Bytes;
use chrono::Utc;
use futures_core::Stream;
use rand::RngCore;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::mpsc;
use uuid::Uuid;

use motely_core::blob::{compute_sha256_hex, validate_sha256};
use motely_core::crypto::{decrypt_range_to_writer, encrypted_plaintext_len, STREAM_CHUNK_SIZE};
use motely_core::drop::{DropFile, UpdateDropInput};
use motely_core::model::{validate_drop_visibility, CoreError, OWNER_USER_ID};

use crate::middleware::AuthedSession;
use crate::routes::auth::infer_device_name;
use crate::routes::mcp::resolve_base_url;
use crate::routes::{ApiError, AppState};

pub const DEFAULT_DROP_MAX_BYTES: u64 = 500 * 1024 * 1024;
pub const DEFAULT_ATTACHMENT_MAX_BYTES: u64 = 200 * 1024 * 1024;
const DEFAULT_CHUNK_SIZE: usize = 2 * 1024 * 1024;
const MIN_CHUNK_SIZE: usize = 256 * 1024;
const MAX_CHUNK_SIZE: usize = 4 * 1024 * 1024;

pub fn drop_max_bytes() -> u64 {
    if crate::demo::enabled() {
        return crate::demo::max_upload_bytes();
    }
    std::env::var("MOTELY_DROP_MAX_BYTES")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_DROP_MAX_BYTES)
}

pub fn attachment_max_bytes() -> u64 {
    if crate::demo::enabled() {
        return crate::demo::max_upload_bytes();
    }
    std::env::var("MOTELY_ATTACHMENT_MAX_BYTES")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_ATTACHMENT_MAX_BYTES)
}

fn sha256_hex_str(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

fn validate_upload_id(id: &str) -> Result<(), ApiError> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_'))
    {
        return Err(CoreError::InvalidInput("无效的分片上传会话标识".into()).into());
    }
    Ok(())
}

/// 从请求头（优先）与表单字段中校验可选预期大小和预期 SHA-256
pub(crate) fn extract_expected_integrity(
    headers: &HeaderMap,
    field_sha: Option<&str>,
    field_size: Option<u64>,
) -> Result<(Option<String>, Option<u64>), ApiError> {
    let hdr_sha = headers
        .get("x-motely-sha256")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let f_sha = field_sha
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let expected_sha = match (hdr_sha, f_sha) {
        (Some(a), Some(b)) if a != b => {
            return Err(CoreError::InvalidInput("请求头与表单中的预期 SHA-256 不一致".into()).into());
        }
        (Some(a), _) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    if let Some(ref sha) = expected_sha {
        validate_sha256(sha)?;
    }

    let hdr_size = match headers.get("x-motely-size").and_then(|v| v.to_str().ok()) {
        Some(raw) if !raw.trim().is_empty() => {
            let parsed = raw
                .trim()
                .parse::<u64>()
                .map_err(|_| CoreError::InvalidInput("X-Motely-Size 必须是正整数".into()))?;
            Some(parsed)
        }
        _ => None,
    };
    let expected_size = match (hdr_size, field_size) {
        (Some(a), Some(b)) if a != b => {
            return Err(CoreError::InvalidInput("请求头与表单中的预期大小不一致".into()).into());
        }
        (Some(a), _) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    Ok((expected_sha, expected_size))
}

pub(crate) fn unprocessable(msg: impl Into<String>) -> Response {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(json!({ "error": msg.into() })),
    )
        .into_response()
}

/// 解析 HTTP Range 单区间请求（bytes=start-end / start- / -suffix）
pub(crate) fn parse_http_range(
    range_hdr: Option<&str>,
    total_len: u64,
) -> Result<Option<(u64, u64)>, ()> {
    let Some(raw) = range_hdr.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let spec = raw.strip_prefix("bytes=").ok_or(())?;
    // 仅处理单区间；多区间直接视为 416 或不支持
    if spec.contains(',') {
        return Err(());
    }
    let (start_s, end_s) = spec.split_once('-').ok_or(())?;
    if total_len == 0 {
        return Err(());
    }
    if start_s.is_empty() {
        let suffix: u64 = end_s.trim().parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total_len.saturating_sub(suffix);
        Ok(Some((start, total_len - 1)))
    } else if end_s.is_empty() {
        let start: u64 = start_s.trim().parse().map_err(|_| ())?;
        if start >= total_len {
            return Err(());
        }
        Ok(Some((start, total_len - 1)))
    } else {
        let start: u64 = start_s.trim().parse().map_err(|_| ())?;
        let end_req: u64 = end_s.trim().parse().map_err(|_| ())?;
        if start > end_req || start >= total_len {
            return Err(());
        }
        Ok(Some((start, end_req.min(total_len - 1))))
    }
}

struct MpscByteStream {
    rx: mpsc::Receiver<Result<Bytes, io::Error>>,
}

impl Stream for MpscByteStream {
    type Item = Result<Bytes, io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

struct ChannelChunkWriter {
    tx: mpsc::Sender<Result<Bytes, io::Error>>,
    buf: Vec<u8>,
}

impl ChannelChunkWriter {
    fn new(tx: mpsc::Sender<Result<Bytes, io::Error>>) -> Self {
        Self {
            tx,
            buf: Vec::with_capacity(STREAM_CHUNK_SIZE),
        }
    }

    fn flush_buf(&mut self) -> io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        let data = Bytes::copy_from_slice(&self.buf);
        self.buf.clear();
        self.tx
            .blocking_send(Ok(data))
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "客户端已断开连接"))
    }
}

impl Write for ChannelChunkWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        if self.buf.len() >= STREAM_CHUNK_SIZE {
            self.flush_buf()?;
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.flush_buf()
    }
}

/// 从静态加密文件执行 O(1) seek 流式 Range 解密并构建 HTTP 响应（带完整校验与 Range 响应头）
#[allow(clippy::too_many_arguments)]
pub(crate) async fn stream_encrypted_file_response(
    key: motely_core::crypto::StorageKey,
    enc_path: PathBuf,
    expected_sha256: String,
    content_type: String,
    disposition: String,
    cache_control: &'static str,
    etag: Option<String>,
    extra_headers: Vec<(&'static str, String)>,
    req_headers: &HeaderMap,
) -> Result<(Response, Option<u64>), ApiError> {
    let meta = tokio::fs::metadata(&enc_path)
        .await
        .map_err(|_| CoreError::NotFound("目标加密文件不存在".into()))?;
    let enc_len = meta.len();
    let total_plain = encrypted_plaintext_len(enc_len)?;

    let range_hdr = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let parsed_range = match parse_http_range(range_hdr.as_deref(), total_plain) {
        Ok(r) => r,
        Err(()) => {
            let mut h = HeaderMap::new();
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{total_plain}")) {
                h.insert(header::CONTENT_RANGE, v);
            }
            return Ok(((StatusCode::RANGE_NOT_SATISFIABLE, h).into_response(), None));
        }
    };

    let (status, start, end_inclusive, resp_len) = match parsed_range {
        Some((s, e)) => (StatusCode::PARTIAL_CONTENT, s, e, e - s + 1),
        None if total_plain == 0 => (StatusCode::OK, 0, 0, 0),
        None => (StatusCode::OK, 0, total_plain - 1, total_plain),
    };

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    headers.insert(
        header::ACCEPT_RANGES,
        HeaderValue::from_static("bytes"),
    );
    headers.insert(
        "X-Motely-No-Compress",
        HeaderValue::from_static("1"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if let Ok(v) = HeaderValue::from_str(&content_type) {
        headers.insert(header::CONTENT_TYPE, v);
    } else {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
    }
    if let Ok(v) = HeaderValue::from_str(&disposition) {
        headers.insert(header::CONTENT_DISPOSITION, v);
    }
    if let Ok(v) = HeaderValue::from_str(&resp_len.to_string()) {
        headers.insert(header::CONTENT_LENGTH, v);
    }
    if let Ok(v) = HeaderValue::from_str(&expected_sha256) {
        headers.insert("X-Motely-SHA256", v);
    }
    if let Ok(v) = HeaderValue::from_str(&total_plain.to_string()) {
        headers.insert("X-Motely-Size", v);
    }
    if status == StatusCode::PARTIAL_CONTENT {
        if let Ok(v) = HeaderValue::from_str(&format!("bytes {start}-{end_inclusive}/{total_plain}"))
        {
            headers.insert(header::CONTENT_RANGE, v);
        }
    }
    if let Some(tag) = etag {
        if let Ok(v) = HeaderValue::from_str(&tag) {
            headers.insert(header::ETAG, v);
        }
    }
    for (k, val) in extra_headers {
        if let Ok(v) = HeaderValue::from_str(&val) {
            headers.insert(k, v);
        }
    }

    if total_plain == 0 {
        return Ok(((status, headers, Body::empty()).into_response(), Some(0)));
    }

    let (tx, rx) = mpsc::channel::<Result<Bytes, io::Error>>(8);
    tokio::task::spawn_blocking(move || {
        let res = (|| -> Result<(), CoreError> {
            let file = File::open(&enc_path)?;
            let mut reader = BufReader::new(file);
            let mut writer = ChannelChunkWriter::new(tx.clone());
            decrypt_range_to_writer(&key, &mut reader, enc_len, start, end_inclusive, &mut writer)?;
            writer.flush()?;
            Ok(())
        })();
        if let Err(e) = res {
            let _ = tx.blocking_send(Err(io::Error::new(io::ErrorKind::InvalidData, e.to_string())));
        }
    });

    let body = Body::from_stream(MpscByteStream { rx });
    Ok(((status, headers, body).into_response(), Some(start)))
}

fn safe_attachment_disposition(orig_name: &str, inline: bool) -> String {
    if inline {
        return "inline".to_string();
    }
    let clean = orig_name.replace(['"', '\\', '\r', '\n'], "_");
    format!("attachment; filename=\"{clean}\"")
}

// ============================================================
// 分片可续传上传会话（同时服务 drop 与 attachment）
// ============================================================

fn default_owner_id() -> String {
    OWNER_USER_ID.to_string()
}

fn default_drop_vis() -> String {
    "private".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UploadSessionMeta {
    upload_id: String,
    target: String, // "drop" | "attachment"
    orig_name: String,
    total_size: u64,
    sha256: String,
    chunk_size: usize,
    total_chunks: u32,
    note: String,
    source_device: String,
    pinned: bool,
    ttl_secs: Option<i64>,
    e2ee: bool,
    enc_nonce: Option<String>,
    orig_mime: Option<String>,
    orig_is_image: bool,
    created_at: i64,
    #[serde(default = "default_owner_id")]
    owner_id: String,
    #[serde(default = "default_drop_vis")]
    visibility: String,
}

#[derive(Debug, Deserialize)]
pub struct InitUploadReq {
    pub target: String,
    pub orig_name: String,
    pub total_size: u64,
    pub sha256: String,
    pub chunk_size: Option<usize>,
    pub note: Option<String>,
    pub source_device: Option<String>,
    pub pinned: Option<bool>,
    pub ttl_secs: Option<i64>,
    pub e2ee: Option<bool>,
    pub enc_nonce: Option<String>,
    pub orig_mime: Option<String>,
    pub orig_is_image: Option<bool>,
    #[serde(default)]
    pub visibility: Option<String>,
}

fn chunk_file_path(session_dir: &Path, index: u32) -> PathBuf {
    session_dir.join(format!("chunk_{index:06}.bin"))
}

fn collect_uploaded_chunks(session_dir: &Path, total_chunks: u32) -> Vec<u32> {
    let mut list = Vec::new();
    for idx in 0..total_chunks {
        if chunk_file_path(session_dir, idx).is_file() {
            list.push(idx);
        }
    }
    list
}

fn find_reusable_upload_session(
    tmp_root: &Path,
    owner_id: &str,
    target: &str,
    sha256: &str,
    total_size: u64,
    orig_name: &str,
    visibility: &str,
) -> Option<UploadSessionMeta> {
    let entries = fs::read_dir(tmp_root).ok()?;
    for entry in entries.flatten() {
        let meta_path = entry.path().join("meta.json");
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(meta) = serde_json::from_str::<UploadSessionMeta>(&raw) {
                if meta.owner_id == owner_id
                    && meta.target == target
                    && meta.sha256 == sha256
                    && meta.total_size == total_size
                    && meta.orig_name == orig_name
                    && meta.visibility == visibility
                {
                    return Some(meta);
                }
            }
        }
    }
    None
}

pub async fn init_chunked_upload(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<InitUploadReq>,
) -> Result<Response, ApiError> {
    let target = req.target.trim().to_ascii_lowercase();
    if target != "drop" && target != "attachment" {
        return Err(CoreError::InvalidInput("target 必须为 drop 或 attachment".into()).into());
    }
    let vis = if target == "drop" {
        validate_drop_visibility(req.visibility.as_deref().unwrap_or("private"))?.to_string()
    } else {
        "private".to_string()
    };
    if req.total_size == 0 {
        return Err(CoreError::InvalidInput("不能上传空文件".into()).into());
    }
    let max_allowed = if target == "drop" {
        drop_max_bytes()
    } else {
        attachment_max_bytes()
    };
    if req.total_size > max_allowed {
        return Err(CoreError::InvalidInput(format!(
            "文件体积超出上限（最大 {} MiB）",
            max_allowed / (1024 * 1024)
        ))
        .into());
    }
    let sha = req.sha256.trim().to_ascii_lowercase();
    validate_sha256(&sha)?;

    let chunk_size = req
        .chunk_size
        .unwrap_or(DEFAULT_CHUNK_SIZE)
        .clamp(MIN_CHUNK_SIZE, MAX_CHUNK_SIZE);
    let total_chunks = ((req.total_size + chunk_size as u64 - 1) / chunk_size as u64) as u32;
    let device_name = req
        .source_device
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| infer_device_name(&headers, None));

    // 对附件：若服务器已存在同 SHA-256 的加密附件且磁盘文件真实存在，绑定当前用户所有权后直接秒传返回
    if target == "attachment" {
        if let Ok(existing) = st.core.get_attachment_meta(&sha) {
            if let Ok(p) = st.core.blobs().attachment_path(&sha) {
                if p.is_file() {
                    st.core
                        .register_attachment_owner(&existing.sha256, &session.user_id)?;
                    return Ok((
                        StatusCode::OK,
                        Json(json!({
                            "instant": true,
                            "upload_id": "",
                            "chunk_size": chunk_size,
                            "total_chunks": total_chunks,
                            "uploaded_chunks": [],
                            "attachment": existing,
                        })),
                    )
                        .into_response());
                }
            }
        }
    }

    let tmp_root = st.core.uploads_tmp_dir();
    fs::create_dir_all(&tmp_root).map_err(CoreError::Io)?;

    // 检查是否存在当前用户的可续传会话
    if let Some(reused) = find_reusable_upload_session(
        &tmp_root,
        &session.user_id,
        &target,
        &sha,
        req.total_size,
        &req.orig_name,
        &vis,
    ) {
        let sdir = tmp_root.join(&reused.upload_id);
        let uploaded = collect_uploaded_chunks(&sdir, reused.total_chunks);
        return Ok((
            StatusCode::OK,
            Json(json!({
                "instant": false,
                "resumed": true,
                "upload_id": reused.upload_id,
                "chunk_size": reused.chunk_size,
                "total_chunks": reused.total_chunks,
                "uploaded_chunks": uploaded,
            })),
        )
            .into_response());
    }

    let upload_id = Uuid::new_v4().to_string();
    let sdir = tmp_root.join(&upload_id);
    fs::create_dir_all(&sdir).map_err(CoreError::Io)?;

    let meta = UploadSessionMeta {
        upload_id: upload_id.clone(),
        target,
        orig_name: req.orig_name,
        total_size: req.total_size,
        sha256: sha,
        chunk_size,
        total_chunks,
        note: req.note.unwrap_or_default(),
        source_device: device_name,
        pinned: req.pinned.unwrap_or(false),
        ttl_secs: req.ttl_secs,
        e2ee: req.e2ee.unwrap_or(false),
        enc_nonce: req.enc_nonce,
        orig_mime: req.orig_mime,
        orig_is_image: req.orig_is_image.unwrap_or(false),
        created_at: Utc::now().timestamp_millis(),
        owner_id: session.user_id,
        visibility: vis,
    };
    let meta_json = serde_json::to_vec(&meta)
        .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?;
    fs::write(sdir.join("meta.json"), meta_json).map_err(CoreError::Io)?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "instant": false,
            "resumed": false,
            "upload_id": upload_id,
            "chunk_size": chunk_size,
            "total_chunks": total_chunks,
            "uploaded_chunks": [],
        })),
    )
        .into_response())
}

pub async fn upload_chunk(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath((upload_id, index)): AxumPath<(String, u32)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    validate_upload_id(&upload_id)?;
    let sdir = st.core.uploads_tmp_dir().join(&upload_id);
    let meta_raw = fs::read_to_string(sdir.join("meta.json"))
        .map_err(|_| CoreError::NotFound("分片上传会话不存在或已过期".into()))?;
    let meta: UploadSessionMeta = serde_json::from_str(&meta_raw)
        .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?;
    if meta.owner_id != session.user_id {
        return Err(CoreError::NotFound("分片上传会话不存在或已过期".into()).into());
    }

    if index >= meta.total_chunks {
        return Err(CoreError::InvalidInput("分片索引超出范围".into()).into());
    }

    let expected_len = if index == meta.total_chunks - 1 {
        let rem = meta.total_size % meta.chunk_size as u64;
        if rem == 0 {
            meta.chunk_size
        } else {
            rem as usize
        }
    } else {
        meta.chunk_size
    };

    if body.len() != expected_len {
        return Ok(unprocessable(format!(
            "分片 #{index} 长度校验失败：预期 {expected_len} 字节，实际 {} 字节",
            body.len()
        )));
    }

    let chunk_sha_hdr = headers
        .get("x-chunk-sha256")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let Some(expected_chunk_sha) = chunk_sha_hdr else {
        return Err(CoreError::InvalidInput("缺少 X-Chunk-SHA256 校验头".into()).into());
    };
    validate_sha256(&expected_chunk_sha)?;

    let actual_sha = compute_sha256_hex(&body);
    if actual_sha != expected_chunk_sha {
        return Ok(unprocessable(format!(
            "分片 #{index} SHA-256 校验失败，可能传输丢包或损坏"
        )));
    }

    let final_chunk = chunk_file_path(&sdir, index);
    let tmp_chunk = sdir.join(format!(".chunk_{index:06}.tmp.{}", Uuid::new_v4()));
    tokio::task::spawn_blocking(move || -> io::Result<()> {
        let mut f = File::create(&tmp_chunk)?;
        f.write_all(&body)?;
        f.sync_all()?;
        fs::rename(&tmp_chunk, &final_chunk)?;
        Ok(())
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?
    .map_err(CoreError::Io)?;

    Ok((
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "index": index,
            "sha256": actual_sha,
        })),
    )
        .into_response())
}

struct MultiChunkReader {
    paths: Vec<PathBuf>,
    cur_idx: usize,
    cur_file: Option<File>,
}

impl MultiChunkReader {
    fn new(paths: Vec<PathBuf>) -> Self {
        Self {
            paths,
            cur_idx: 0,
            cur_file: None,
        }
    }
}

impl Read for MultiChunkReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.cur_file.is_none() {
                if self.cur_idx >= self.paths.len() {
                    return Ok(0);
                }
                let f = File::open(&self.paths[self.cur_idx])?;
                self.cur_file = Some(f);
                self.cur_idx += 1;
            }
            let n = self.cur_file.as_mut().unwrap().read(buf)?;
            if n > 0 {
                return Ok(n);
            }
            self.cur_file = None;
        }
    }
}

pub async fn complete_chunked_upload(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(upload_id): AxumPath<String>,
) -> Result<Response, ApiError> {
    validate_upload_id(&upload_id)?;
    let sdir = st.core.uploads_tmp_dir().join(&upload_id);
    let meta_raw = fs::read_to_string(sdir.join("meta.json"))
        .map_err(|_| CoreError::NotFound("分片上传会话不存在或已过期".into()))?;
    let meta: UploadSessionMeta = serde_json::from_str(&meta_raw)
        .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?;
    if meta.owner_id != session.user_id {
        return Err(CoreError::NotFound("分片上传会话不存在或已过期".into()).into());
    }

    let mut chunk_paths = Vec::with_capacity(meta.total_chunks as usize);
    let mut missing = Vec::new();
    for idx in 0..meta.total_chunks {
        let p = chunk_file_path(&sdir, idx);
        if p.is_file() {
            chunk_paths.push(p);
        } else {
            missing.push(idx);
        }
    }
    if !missing.is_empty() {
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": format!("仍有 {} 个分片未上传完成", missing.len()),
                "missing_chunks": missing,
            })),
        )
            .into_response());
    }

    let core = st.core.clone();
    let sdir_clean = sdir.clone();
    let meta_clone = meta.clone();
    let uid = session.user_id.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<serde_json::Value, CoreError> {
        let reader = BufReader::new(MultiChunkReader::new(chunk_paths));
        if meta_clone.target == "drop" {
            let item = core.save_drop_file_from_reader_for_user(
                &uid,
                &meta_clone.orig_name,
                reader,
                Some(meta_clone.total_size),
                Some(&meta_clone.sha256),
                &meta_clone.note,
                &meta_clone.source_device,
                meta_clone.pinned,
                meta_clone.ttl_secs,
                &meta_clone.visibility,
            )?;
            let _ = fs::remove_dir_all(&sdir_clean);
            Ok(json!({
                "target": "drop",
                "drop_file": item,
            }))
        } else {
            let att = core.save_attachment_from_reader_for_user(
                &uid,
                &meta_clone.orig_name,
                reader,
                Some(meta_clone.total_size),
                Some(&meta_clone.sha256),
                meta_clone.e2ee,
                meta_clone.enc_nonce.as_deref(),
                meta_clone.orig_mime.as_deref(),
                meta_clone.orig_is_image,
            )?;
            let _ = fs::remove_dir_all(&sdir_clean);
            Ok(json!({
                "target": "attachment",
                "attachment": att,
            }))
        }
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?;

    match result {
        Ok(payload) => Ok((StatusCode::CREATED, Json(payload)).into_response()),
        Err(CoreError::InvalidInput(msg)) => Ok(unprocessable(msg)),
        Err(other) => Err(other.into()),
    }
}

pub async fn cancel_chunked_upload(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(upload_id): AxumPath<String>,
) -> Result<impl IntoResponse, ApiError> {
    validate_upload_id(&upload_id)?;
    let sdir = st.core.uploads_tmp_dir().join(&upload_id);
    if sdir.exists() {
        if let Ok(meta_raw) = fs::read_to_string(sdir.join("meta.json")) {
            if let Ok(meta) = serde_json::from_str::<UploadSessionMeta>(&meta_raw) {
                if meta.owner_id != session.user_id {
                    return Err(CoreError::NotFound("分片上传会话不存在".into()).into());
                }
            }
        }
        let _ = fs::remove_dir_all(&sdir);
    }
    Ok(Json(json!({ "ok": true })))
}

// ============================================================
// 文件中转站 CRUD + 直传 + 流式下载 + 临时提取链接
// ============================================================

#[derive(Deserialize)]
pub struct ListDropQuery {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub scope: Option<String>,
}

pub async fn list_drop(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Query(query): Query<ListDropQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let (items, stats) = tokio::task::spawn_blocking(move || {
        let items = core.list_drop_files_for_user(
            &uid,
            query.q.as_deref(),
            query.kind.as_deref(),
            query.scope.as_deref(),
        )?;
        let stats = core.drop_stats_for_user(&uid)?;
        Ok::<_, CoreError>((items, stats))
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    Ok(Json(json!({
        "items": items,
        "stats": stats,
        "max_bytes": drop_max_bytes(),
    })))
}

pub async fn upload_drop_direct(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    let mut file_name: Option<String> = None;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut note = String::new();
    let mut source_device: Option<String> = None;
    let mut pinned = false;
    let mut ttl_secs: Option<i64> = None;
    let mut expected_sha: Option<String> = None;
    let mut expected_size: Option<u64> = None;
    let mut orig_name_field: Option<String> = None;
    let mut visibility = String::from("private");

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| CoreError::InvalidInput(format!("解析中转上传表单失败: {e}")))?
    {
        match field.name() {
            Some("note") => note = field.text().await.unwrap_or_default(),
            Some("source_device") => source_device = Some(field.text().await.unwrap_or_default()),
            Some("pinned") => {
                let v = field.text().await.unwrap_or_default();
                pinned = v == "1" || v == "true";
            }
            Some("ttl_secs") => {
                if let Ok(v) = field.text().await.unwrap_or_default().trim().parse::<i64>() {
                    ttl_secs = Some(v);
                }
            }
            Some("visibility") => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    visibility = v;
                }
            }
            Some("expected_sha256") => expected_sha = Some(field.text().await.unwrap_or_default()),
            Some("expected_size") => {
                if let Ok(v) = field.text().await.unwrap_or_default().trim().parse::<u64>() {
                    expected_size = Some(v);
                }
            }
            Some("orig_name") => orig_name_field = Some(field.text().await.unwrap_or_default()),
            name if name == Some("file") || file_bytes.is_none() => {
                file_name = field.file_name().map(|s| s.to_string());
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| CoreError::InvalidInput(format!("读取上传文件失败: {e}")))?;
                file_bytes = Some(data.to_vec());
            }
            _ => {}
        }
    }

    let vis = validate_drop_visibility(&visibility)?.to_string();
    let bytes = file_bytes.ok_or_else(|| CoreError::InvalidInput("缺少 file 字段".into()))?;
    if bytes.len() as u64 > drop_max_bytes() {
        return Err(CoreError::InvalidInput("文件体积超出中转站上限".into()).into());
    }

    let (exp_sha, exp_size) =
        extract_expected_integrity(&headers, expected_sha.as_deref(), expected_size)?;
    let name = orig_name_field
        .filter(|s| !s.trim().is_empty())
        .or(file_name)
        .unwrap_or_else(|| "file.bin".to_string());
    let dev = source_device
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| infer_device_name(&headers, None));

    let core = st.core.clone();
    let uid = session.user_id.clone();
    let res = tokio::task::spawn_blocking(move || {
        core.save_drop_file_from_reader_for_user(
            &uid,
            &name,
            io::Cursor::new(bytes),
            exp_size,
            exp_sha.as_deref(),
            &note,
            &dev,
            pinned,
            ttl_secs,
            &vis,
        )
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?;

    match res {
        Ok(item) => Ok((StatusCode::CREATED, Json(item)).into_response()),
        Err(CoreError::InvalidInput(msg)) => Ok(unprocessable(msg)),
        Err(other) => Err(other.into()),
    }
}

#[derive(Deserialize)]
pub struct DropDownloadQuery {
    pub thumb: Option<u8>,
    pub inline: Option<u8>,
}

pub async fn download_drop(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<DropDownloadQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let core = st.core.clone();
    let id_clone = id.clone();
    let uid = session.user_id.clone();
    let meta = tokio::task::spawn_blocking(move || core.get_drop_file_for_user(&uid, &id_clone))
        .await
        .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    if query.thumb == Some(1) {
        let core_t = st.core.clone();
        let id_t = id.clone();
        let thumb_res = tokio::task::spawn_blocking(move || core_t.get_drop_thumb(&id_t))
            .await
            .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))?;
        if let Ok(bytes) = thumb_res {
            let ct = motely_core::detect_image_mime(&bytes, "image/jpeg");
            let mut h = HeaderMap::new();
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
            h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
            if let Ok(v) = HeaderValue::from_str(ct) {
                h.insert(header::CONTENT_TYPE, v);
            }
            return Ok((StatusCode::OK, h, Body::from(bytes)).into_response());
        }
    }

    let enc_path = st.core.drop_file_path(&id)?;
    let inline = query.inline == Some(1) && meta.is_image;
    let disp = safe_attachment_disposition(&meta.orig_name, inline);
    let (resp, range_start) = stream_encrypted_file_response(
        st.core.storage_key(),
        enc_path,
        meta.sha256.clone(),
        meta.mime.clone(),
        disp,
        "no-store",
        Some(format!("\"drop-{}\"", meta.sha256)),
        Vec::new(),
        &headers,
    )
    .await?;

    if range_start == Some(0) && !inline {
        let core_inc = st.core.clone();
        let _ = tokio::task::spawn_blocking(move || core_inc.increment_drop_download(&id)).await;
    }

    Ok(resp)
}

pub async fn update_drop(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(id): AxumPath<String>,
    Json(input): Json<UpdateDropInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let updated = tokio::task::spawn_blocking(move || {
        core.update_drop_file_for_user(&uid, is_owner, &id, input)
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;
    Ok(Json(updated))
}

pub async fn delete_drop(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(id): AxumPath<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let deleted =
        tokio::task::spawn_blocking(move || core.delete_drop_file_for_user(&uid, is_owner, &id))
            .await
            .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;
    if !deleted {
        return Err(CoreError::NotFound("中转文件不存在".into()).into());
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn purge_expired_drop(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    if !session.is_owner() {
        return Err(CoreError::Forbidden("仅空间管理员可执行过期文件清理".into()).into());
    }
    let core = st.core.clone();
    let purged = tokio::task::spawn_blocking(move || core.purge_expired_drop_files())
        .await
        .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;
    Ok(Json(json!({ "purged": purged })))
}

#[derive(Debug, Deserialize)]
pub struct CopyAttachmentToDropReq {
    pub sha256: String,
    pub orig_name: Option<String>,
    pub note: Option<String>,
    pub source_device: Option<String>,
    pub pinned: Option<bool>,
    pub ttl_secs: Option<i64>,
    #[serde(default)]
    pub visibility: Option<String>,
}

/// 零重传直转：将笔记中的普通附件存入文件中转站
pub async fn copy_attachment_to_drop(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<CopyAttachmentToDropReq>,
) -> Result<Response, ApiError> {
    let sha = req.sha256.trim().to_ascii_lowercase();
    validate_sha256(&sha)?;
    let vis = validate_drop_visibility(req.visibility.as_deref().unwrap_or("private"))?.to_string();

    let device_name = req
        .source_device
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| infer_device_name(&headers, None));

    let core = st.core.clone();
    let uid = session.user_id.clone();
    let orig_name = req.orig_name;
    let note = req.note.unwrap_or_default();
    let pinned = req.pinned.unwrap_or(false);
    let ttl_secs = req.ttl_secs;

    let (item, already_exists) = tokio::task::spawn_blocking(move || {
        core.copy_attachment_to_drop_for_user(
            &uid,
            &sha,
            orig_name.as_deref(),
            &note,
            &device_name,
            pinned,
            ttl_secs,
            &vis,
            drop_max_bytes(),
        )
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    let status = if already_exists {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(json!({
            "drop_file": item,
            "already_exists": already_exists,
        })),
    )
        .into_response())
}

/// 零重传直转：将中转站文件转存为笔记附件（供快捷发送到笔记使用）
pub async fn copy_drop_to_attachment(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(id): AxumPath<String>,
) -> Result<Response, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let (att, reused) = tokio::task::spawn_blocking(move || {
        core.copy_drop_to_attachment_for_user(&uid, &id, attachment_max_bytes())
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    let status = if reused {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(json!({
            "attachment": att,
            "reused": reused,
        })),
    )
        .into_response())
}

// ============================================================
// 单文件免鉴权临时提取链接（/d/:token + /api/drop-share/:token）
// ============================================================

#[derive(Debug, Clone, Serialize)]
pub struct DropShareInfo {
    pub id: String,
    pub file_id: String,
    pub share_url: String,
    pub max_downloads: Option<i64>,
    pub download_count: i64,
    pub expires_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Deserialize, Default)]
pub struct UpsertDropShareReq {
    pub ttl_hours: Option<i64>,
    pub max_downloads: Option<i64>,
}

fn generate_drop_share_token() -> String {
    let mut raw = [0u8; 20];
    rand::thread_rng().fill_bytes(&mut raw);
    hex::encode(raw)
}

fn build_drop_share_url(base_url: Option<&str>, token: &str) -> String {
    match base_url {
        Some(b) => format!("{b}/d/{token}"),
        None => format!("/d/{token}"),
    }
}

pub async fn get_drop_share(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(file_id): AxumPath<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let info = tokio::task::spawn_blocking(move || -> Result<_, CoreError> {
        let _ = core.get_drop_file_for_user(&uid, &file_id)?;
        let now = Utc::now().timestamp_millis();
        let db = core.db().lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let row = db.conn().query_row(
            "SELECT id, file_id, max_downloads, download_count, expires_at, created_at
             FROM drop_shares
             WHERE file_id = ?1
               AND revoked_at IS NULL
               AND (expires_at IS NULL OR expires_at > ?2)
               AND (max_downloads IS NULL OR download_count < max_downloads)
             ORDER BY created_at DESC LIMIT 1",
            params![&file_id, now],
            |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "file_id": r.get::<_, String>(1)?,
                    "max_downloads": r.get::<_, Option<i64>>(2)?,
                    "download_count": r.get::<_, i64>(3)?,
                    "expires_at": r.get::<_, Option<i64>>(4)?,
                    "created_at": r.get::<_, i64>(5)?,
                }))
            },
        );
        match row {
            Ok(data) => Ok(json!({ "active": true, "share": data })),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(json!({ "active": false, "share": null })),
            Err(e) => Err(CoreError::Db(e)),
        }
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    Ok(Json(info))
}

pub async fn create_drop_share(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(file_id): AxumPath<String>,
    headers: HeaderMap,
    Json(req): Json<UpsertDropShareReq>,
) -> Result<impl IntoResponse, ApiError> {
    let base_url = resolve_base_url(&st, &headers);
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let info = tokio::task::spawn_blocking(move || -> Result<DropShareInfo, CoreError> {
        let drop = core.get_drop_file_for_user(&uid, &file_id)?;
        if !(drop.owner_id == uid || (is_owner && drop.visibility == "family")) {
            return Err(CoreError::Forbidden("仅上传者本人或空间管理员可签发该中转文件提取链接".into()));
        }
        let now = Utc::now().timestamp_millis();
        let ttl_hours = req.ttl_hours.unwrap_or(24).clamp(1, 24 * 365);
        let expires_at = Some(now + ttl_hours * 3600 * 1000);
        let max_downloads = req.max_downloads.filter(|&m| m > 0);
        let token = generate_drop_share_token();
        let token_hash = sha256_hex_str(&token);
        let id = Uuid::new_v4().to_string();

        let db = core.db().lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        // 签发新提取链接前先作废旧链接，确保一文一码且 token 仅显示这次
        db.conn().execute(
            "UPDATE drop_shares SET revoked_at = ?1 WHERE file_id = ?2 AND revoked_at IS NULL",
            params![now, &file_id],
        )?;
        db.conn().execute(
            "INSERT INTO drop_shares (id, file_id, token_hash, max_downloads, download_count, expires_at, created_at, created_by)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7)",
            params![&id, &file_id, &token_hash, max_downloads, expires_at, now, &uid],
        )?;

        Ok(DropShareInfo {
            id,
            file_id,
            share_url: build_drop_share_url(base_url.as_deref(), &token),
            max_downloads,
            download_count: 0,
            expires_at,
            created_at: now,
        })
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    Ok((StatusCode::CREATED, Json(info)))
}

pub async fn revoke_drop_share(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    AxumPath(file_id): AxumPath<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    tokio::task::spawn_blocking(move || -> Result<(), CoreError> {
        let drop = core.get_drop_file_for_user(&uid, &file_id)?;
        if !(drop.owner_id == uid || (is_owner && drop.visibility == "family")) {
            return Err(CoreError::Forbidden("仅上传者本人或空间管理员可撤销该中转文件提取链接".into()));
        }
        let now = Utc::now().timestamp_millis();
        let db = core.db().lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        db.conn().execute(
            "UPDATE drop_shares SET revoked_at = ?1 WHERE file_id = ?2 AND revoked_at IS NULL",
            params![now, &file_id],
        )?;
        Ok(())
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    Ok(Json(json!({ "ok": true })))
}

fn load_valid_drop_share(
    conn: &rusqlite::Connection,
    token: &str,
) -> Result<(String, DropFile, Option<i64>, i64, Option<i64>), CoreError> {
    let clean = token.trim();
    if clean.is_empty() || clean.len() > 128 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CoreError::NotFound("提取链接无效或已失效".into()));
    }
    let token_hash = sha256_hex_str(clean);
    let now = Utc::now().timestamp_millis();
    conn.query_row(
        "SELECT s.id, s.max_downloads, s.download_count, s.expires_at,
                f.id, f.orig_name, f.mime, f.is_image, f.size, f.sha256, f.note, f.source_device,
                f.pinned, f.expires_at, f.download_count, f.created_at, f.updated_at,
                COALESCE(f.owner_id, 'owner'),
                COALESCE(u.display_name, u.username, CASE WHEN COALESCE(f.owner_id, 'owner') = 'owner' THEN '管理员' ELSE '成员' END),
                COALESCE(f.visibility, 'private')
         FROM drop_shares s
         JOIN drop_files f ON f.id = s.file_id
         LEFT JOIN users u ON u.id = COALESCE(f.owner_id, 'owner')
         WHERE s.token_hash = ?1
           AND s.revoked_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > ?2)
           AND (s.max_downloads IS NULL OR s.download_count < s.max_downloads)
           AND (f.pinned = 1 OR f.expires_at IS NULL OR f.expires_at > ?2)",
        params![token_hash, now],
        |r| {
            let file = DropFile {
                id: r.get(4)?,
                orig_name: r.get(5)?,
                mime: r.get(6)?,
                is_image: r.get::<_, i64>(7)? != 0,
                size: r.get(8)?,
                sha256: r.get(9)?,
                note: r.get(10)?,
                source_device: r.get(11)?,
                pinned: r.get::<_, i64>(12)? != 0,
                expires_at: r.get(13)?,
                download_count: r.get(14)?,
                created_at: r.get(15)?,
                updated_at: r.get(16)?,
                owner_id: r.get(17)?,
                owner_name: r.get(18)?,
                visibility: r.get(19)?,
            };
            Ok((
                r.get::<_, String>(0)?,
                file,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<i64>>(3)?,
            ))
        },
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => CoreError::NotFound("提取链接不存在、已过期或已达到下载次数上限".into()),
        other => CoreError::Db(other),
    })
}

pub async fn get_public_drop_share(
    State(st): State<AppState>,
    AxumPath(token): AxumPath<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<_, CoreError> {
        let db = core.db().lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (_sid, file, max_dl, dl_cnt, exp) = load_valid_drop_share(db.conn(), &token)?;
        Ok(json!({
            "file": {
                "id": file.id,
                "orig_name": file.orig_name,
                "mime": file.mime,
                "is_image": file.is_image,
                "size": file.size,
                "sha256": file.sha256,
                "note": file.note,
                "source_device": file.source_device,
                "created_at": file.created_at,
            },
            "max_downloads": max_dl,
            "download_count": dl_cnt,
            "expires_at": exp,
        }))
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    Ok(Json(payload))
}

pub async fn download_public_drop_share(
    State(st): State<AppState>,
    AxumPath(token): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let core = st.core.clone();
    let token_clone = token.clone();
    let (share_id, file) = tokio::task::spawn_blocking(move || -> Result<_, CoreError> {
        let db = core.db().lock().map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
        let (sid, file, _max_dl, _cnt, _exp) = load_valid_drop_share(db.conn(), &token_clone)?;
        Ok((sid, file))
    })
    .await
    .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;

    // 若非 Range 续传后续分片（即无 Range 或 Range 从 0 开始），必须先原子抢占一次下载名额，防止并发突破 max_downloads=1
    let range_hdr = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let is_start_zero = match parse_http_range(range_hdr.as_deref(), file.size.max(0) as u64) {
        Ok(Some((s, _))) => s == 0,
        Ok(None) => true,
        Err(()) => false,
    };

    if is_start_zero {
        let core_claim = st.core.clone();
        let sid_claim = share_id.clone();
        let fid_claim = file.id.clone();
        let ok = tokio::task::spawn_blocking(move || -> Result<bool, CoreError> {
            let now = Utc::now().timestamp_millis();
            let db = core_claim
                .db()
                .lock()
                .map_err(|_| CoreError::Db(rusqlite::Error::InvalidQuery))?;
            let changed = db.conn().execute(
                "UPDATE drop_shares
                 SET download_count = download_count + 1
                 WHERE id = ?1
                   AND revoked_at IS NULL
                   AND (expires_at IS NULL OR expires_at > ?2)
                   AND (max_downloads IS NULL OR download_count < max_downloads)",
                params![&sid_claim, now],
            )?;
            if changed > 0 {
                let _ = db.conn().execute(
                    "UPDATE drop_files SET download_count = download_count + 1 WHERE id = ?1",
                    params![&fid_claim],
                );
                Ok(true)
            } else {
                Ok(false)
            }
        })
        .await
        .map_err(|e| CoreError::Io(io::Error::new(io::ErrorKind::Other, e)))??;
        if !ok {
            return Err(CoreError::NotFound("提取链接已达到下载次数上限或已失效".into()).into());
        }
    }

    let enc_path = st.core.drop_file_path(&file.id)?;
    let disp = safe_attachment_disposition(&file.orig_name, false);
    let (resp, _) = stream_encrypted_file_response(
        st.core.storage_key(),
        enc_path,
        file.sha256,
        file.mime,
        disp,
        "no-store",
        None,
        Vec::new(),
        &headers,
    )
    .await?;
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use axum::http::Request;
    use motely_auth::setup::SetupTokenManager;
    use motely_core::MotelyCore;
    use tower::ServiceExt;

    #[test]
    fn parse_http_range_covers_standard_and_invalid_cases() {
        assert_eq!(parse_http_range(None, 1000).unwrap(), None);
        assert_eq!(parse_http_range(Some("bytes=0-99"), 1000).unwrap(), Some((0, 99)));
        assert_eq!(parse_http_range(Some("bytes=900-9999"), 1000).unwrap(), Some((900, 999)));
        assert_eq!(parse_http_range(Some("bytes=500-"), 1000).unwrap(), Some((500, 999)));
        assert_eq!(parse_http_range(Some("bytes=-200"), 1000).unwrap(), Some((800, 999)));
        assert!(parse_http_range(Some("bytes=1000-1005"), 1000).is_err());
        assert!(parse_http_range(Some("bytes=10-5"), 1000).is_err());
        assert!(parse_http_range(Some("bytes=0-1,2-3"), 1000).is_err());
    }

    #[tokio::test]
    async fn chunked_upload_range_download_one_time_share_and_verify_blobs() {
        let tmp = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(tmp.path(), None).unwrap();
        let (token_plain, _dev_id) = {
            let db = core.db().lock().unwrap();
            let now = Utc::now().timestamp_millis();
            db.conn()
                .execute(
                    "INSERT INTO auth_config (id, passphrase_hash, totp_enabled, updated_at) VALUES (1, 'h', 0, ?1)",
                    params![now],
                )
                .unwrap();
            motely_auth::session::create_session(db.conn(), "Mac", "desktop", 30).unwrap()
        };

        let app = crate::router::build_router(core, None, SetupTokenManager::new(), None);
        let auth_hdr = format!("Bearer {token_plain}");

        // 构造一个跨越多个 MTLY1 加密块的文件（640 KiB）
        let raw_data: Vec<u8> = (0..(640 * 1024 + 55)).map(|i| ((i * 17) % 251) as u8).collect();
        let full_sha = compute_sha256_hex(&raw_data);
        let chunk_sz = 256 * 1024usize;

        // 1. 初始化分片上传
        let init_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/uploads/init")
                    .header("authorization", &auth_hdr)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "target": "drop",
                            "orig_name": "big-bundle.bin",
                            "total_size": raw_data.len(),
                            "sha256": full_sha,
                            "chunk_size": chunk_sz,
                            "note": "跨设备测试包",
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(init_res.status(), StatusCode::CREATED);
        let init_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(init_res.into_body(), 65536).await.unwrap()).unwrap();
        let upload_id = init_json["upload_id"].as_str().unwrap().to_string();
        assert_eq!(init_json["total_chunks"].as_u64().unwrap(), 3);

        // 2. 故意发送一片错误 SHA-256 的分片，必须返回 422 拒收
        let c0 = &raw_data[0..chunk_sz];
        let bad_chunk_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/uploads/{upload_id}/chunks/0"))
                    .header("authorization", &auth_hdr)
                    .header("x-chunk-sha256", "0".repeat(64))
                    .body(Body::from(c0.to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_chunk_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // 3. 逐片正确上传
        for idx in 0..3usize {
            let start = idx * chunk_sz;
            let end = ((idx + 1) * chunk_sz).min(raw_data.len());
            let slice = &raw_data[start..end];
            let csha = compute_sha256_hex(slice);
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("PUT")
                        .uri(format!("/api/uploads/{upload_id}/chunks/{idx}"))
                        .header("authorization", &auth_hdr)
                        .header("x-chunk-sha256", csha)
                        .body(Body::from(slice.to_vec()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
        }

        // 4. 合并完成
        let comp_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/uploads/{upload_id}/complete"))
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(comp_res.status(), StatusCode::CREATED);
        let comp_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(comp_res.into_body(), 65536).await.unwrap()).unwrap();
        let file_id = comp_json["drop_file"]["id"].as_str().unwrap().to_string();
        assert_eq!(comp_json["drop_file"]["sha256"].as_str().unwrap(), full_sha);

        // 5. 未鉴权访问中转站文件必须返回 401
        let unauth_dl = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/drop/{file_id}/download"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_dl.status(), StatusCode::UNAUTHORIZED);

        // 6. 分段 Range 下载拼接后应与原文件完全逐字节一致
        let split = 300_000usize;
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/drop/{file_id}/download"))
                    .header("authorization", &auth_hdr)
                    .header("range", format!("bytes=0-{}", split - 1))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r1.headers().get("x-motely-sha256").unwrap(), &full_sha);
        let b1 = to_bytes(r1.into_body(), raw_data.len() + 1024).await.unwrap();

        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/drop/{file_id}/download"))
                    .header("authorization", &auth_hdr)
                    .header("range", format!("bytes={split}-"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::PARTIAL_CONTENT);
        let b2 = to_bytes(r2.into_body(), raw_data.len() + 1024).await.unwrap();

        let mut reassembled = Vec::with_capacity(raw_data.len());
        reassembled.extend_from_slice(&b1);
        reassembled.extend_from_slice(&b2);
        assert_eq!(reassembled, raw_data);

        // 7. 创建一次即焚提取外链：第一次免鉴权下载 200 且逐字节一致，第二次 404
        let sh_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/drop/{file_id}/share"))
                    .header("authorization", &auth_hdr)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"ttl_hours":1,"max_downloads":1}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sh_res.status(), StatusCode::CREATED);
        let sh_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(sh_res.into_body(), 65536).await.unwrap()).unwrap();
        let share_url = sh_json["share_url"].as_str().unwrap();
        let share_token = share_url.rsplit('/').next().unwrap();

        let pub1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/drop-share/{share_token}/download"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pub1.status(), StatusCode::OK);
        let pub_bytes = to_bytes(pub1.into_body(), raw_data.len() + 1024).await.unwrap();
        assert_eq!(pub_bytes.as_ref(), raw_data.as_slice());

        let pub2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/drop-share/{share_token}/download"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pub2.status(), StatusCode::NOT_FOUND);

        // 8. 笔记附件上传带错误 X-Motely-SHA256 必须返回 422 拒收
        let boundary = "----MotelyTestBoundary";
        let att_payload = b"note attachment payload integrity check";
        let mut mp = Vec::new();
        mp.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\nContent-Type: text/plain\r\n\r\n").as_bytes());
        mp.extend_from_slice(att_payload);
        mp.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let bad_att = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/attachments")
                    .header("authorization", &auth_hdr)
                    .header("content-type", format!("multipart/form-data; boundary={boundary}"))
                    .header("x-motely-sha256", "f".repeat(64))
                    .body(Body::from(mp.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_att.status(), StatusCode::UNPROCESSABLE_ENTITY);

        let good_att = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/attachments")
                    .header("authorization", &auth_hdr)
                    .header("content-type", format!("multipart/form-data; boundary={boundary}"))
                    .header("x-motely-sha256", compute_sha256_hex(att_payload))
                    .header("x-motely-size", att_payload.len().to_string())
                    .body(Body::from(mp))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_att.status(), StatusCode::CREATED);

        // 9. 深度完整性校验 API
        let ver_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/system/verify-blobs")
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ver_res.status(), StatusCode::OK);
        let ver_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(ver_res.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(ver_json["attachments_checked"].as_u64().unwrap(), 1);
        assert_eq!(ver_json["drop_files_checked"].as_u64().unwrap(), 1);
        assert_eq!(ver_json["ok_count"].as_u64().unwrap(), 2);
        assert_eq!(ver_json["failed"].as_array().unwrap().len(), 0);

        // 10. 笔记附件直转中转站（首次 201、重复 200）→ 下载校验一致
        let att_sha = compute_sha256_hex(att_payload);
        let to_drop_1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/drop/from-attachment")
                    .header("authorization", &auth_hdr)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "sha256": att_sha,
                            "note": "来自笔记《测试》",
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(to_drop_1.status(), StatusCode::CREATED);
        let td1_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(to_drop_1.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(td1_json["already_exists"].as_bool().unwrap(), false);
        let promoted_drop_id = td1_json["drop_file"]["id"].as_str().unwrap().to_string();

        let to_drop_2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/drop/from-attachment")
                    .header("authorization", &auth_hdr)
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "sha256": att_sha }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(to_drop_2.status(), StatusCode::OK);
        let td2_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(to_drop_2.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(td2_json["already_exists"].as_bool().unwrap(), true);
        assert_eq!(td2_json["drop_file"]["id"].as_str().unwrap(), promoted_drop_id);

        let dl_promoted = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/drop/{promoted_drop_id}/download"))
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dl_promoted.status(), StatusCode::OK);
        let dl_bytes = to_bytes(dl_promoted.into_body(), 65536).await.unwrap();
        assert_eq!(dl_bytes.as_ref(), att_payload);

        // 11. 中转站文件直转笔记附件（首次 201、二次 200）→ 删除中转站后附件仍可读取
        let raw_drop_2 = b"another drop file payload for note promotion";
        let drop2_sha = compute_sha256_hex(raw_drop_2);
        let mut mp2 = Vec::new();
        mp2.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"note-doc.txt\"\r\nContent-Type: text/plain\r\n\r\n").as_bytes());
        mp2.extend_from_slice(raw_drop_2);
        mp2.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let up_drop2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/drop")
                    .header("authorization", &auth_hdr)
                    .header("content-type", format!("multipart/form-data; boundary={boundary}"))
                    .body(Body::from(mp2))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(up_drop2.status(), StatusCode::CREATED);
        let up_drop2_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(up_drop2.into_body(), 65536).await.unwrap()).unwrap();
        let drop2_id = up_drop2_json["id"].as_str().unwrap().to_string();

        let to_att_1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/drop/{drop2_id}/to-attachment"))
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(to_att_1.status(), StatusCode::CREATED);
        let ta1_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(to_att_1.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(ta1_json["reused"].as_bool().unwrap(), false);
        assert_eq!(ta1_json["attachment"]["sha256"].as_str().unwrap(), drop2_sha);

        let to_att_2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/drop/{drop2_id}/to-attachment"))
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(to_att_2.status(), StatusCode::OK);
        let ta2_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(to_att_2.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(ta2_json["reused"].as_bool().unwrap(), true);

        let del_drop2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/api/drop/{drop2_id}"))
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_drop2.status(), StatusCode::OK);

        let get_att2 = app
            .oneshot(
                Request::builder()
                    .uri(format!("/a/{drop2_sha}"))
                    .header("authorization", &auth_hdr)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_att2.status(), StatusCode::OK);
        let att2_bytes = to_bytes(get_att2.into_body(), 65536).await.unwrap();
        assert_eq!(att2_bytes.as_ref(), raw_drop_2);
    }
}
