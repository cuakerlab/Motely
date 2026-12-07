pub mod auth;
pub mod mcp;
pub mod ops;
pub mod share;
pub mod sync;
pub mod updates;
pub mod vault;

use axum::body::Body;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use motely_auth::pairing::PairingManager;
use motely_auth::ratelimit::LoginRateLimiter;
use motely_auth::setup::SetupTokenManager;
use motely_core::model::{CoreError, CreateNoteInput, RestoreRevisionInput, UpdateNoteInput};
use motely_core::MotelyCore;

#[derive(Clone)]
pub struct AppState {
    pub core: MotelyCore,
    pub setup_tokens: SetupTokenManager,
    pub rate_limiter: LoginRateLimiter,
    pub pairing: PairingManager,
    pub pending_totp: auth::PendingTotp,
    pub public_domain: Option<String>,
}

pub struct ApiError(pub CoreError);

impl From<CoreError> for ApiError {
    fn from(value: CoreError) -> Self {
        Self(value)
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(value: rusqlite::Error) -> Self {
        Self(CoreError::Db(value))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, body) = match &self.0 {
            CoreError::VersionConflict { current } => (
                StatusCode::CONFLICT,
                json!({ "error": self.0.to_string(), "current_version": current }),
            ),
            CoreError::NotFound(_) => (StatusCode::NOT_FOUND, json!({ "error": self.0.to_string() })),
            CoreError::InvalidInput(_) => {
                (StatusCode::BAD_REQUEST, json!({ "error": self.0.to_string() }))
            }
            CoreError::Crypto(_) | CoreError::Db(_) | CoreError::Io(_) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": self.0.to_string() }),
            ),
        };
        (status, Json(body)).into_response()
    }
}

pub async fn health() -> impl IntoResponse {
    Json(json!({ "ok": true, "service": "motely", "version": env!("CARGO_PKG_VERSION") }))
}

pub async fn list_notebooks(State(st): State<AppState>) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let list = tokio::task::spawn_blocking(move || core.list_notebooks())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

/// 首屏聚合接口：一次返回笔记列表、笔记本与标签。
///
/// 客户端与服务端之间隔着跨洋链路，每个 HTTP 请求都要付一次 TLS 握手
/// 加上 frp 隧道建连的开销。首屏原本要并发打三个查询，合成一次之后
/// 能明显缩短「正在同步你的笔记」骨架屏停留的时间。
pub async fn bootstrap(State(st): State<AppState>) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let (notes, notebooks, tags) = tokio::task::spawn_blocking(move || {
        let notes = core.list_notes(None, None, false)?;
        let notebooks = core.list_notebooks()?;
        let tags = core.list_tags()?;
        Ok::<_, CoreError>((notes, notebooks, tags))
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(json!({
        "notes": notes,
        "notebooks": notebooks,
        "tags": tags,
    })))
}

#[derive(Deserialize)]
pub struct ListNotesQuery {
    pub notebook: Option<String>,
    pub tag: Option<String>,
    #[serde(default)]
    pub pinned: bool,
}

pub async fn list_notes(
    State(st): State<AppState>,
    Query(q): Query<ListNotesQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let list = tokio::task::spawn_blocking(move || {
        core.list_notes(q.notebook.as_deref(), q.tag.as_deref(), q.pinned)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn create_note(
    State(st): State<AppState>,
    Json(input): Json<CreateNoteInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note = tokio::task::spawn_blocking(move || core.create_note(input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok((StatusCode::CREATED, Json(note)))
}

pub async fn get_note(
    State(st): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note = tokio::task::spawn_blocking(move || core.get_note(&id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

pub async fn update_note(
    State(st): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<UpdateNoteInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note = tokio::task::spawn_blocking(move || core.update_note(&id, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

pub async fn delete_note(
    State(st): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    tokio::task::spawn_blocking(move || core.delete_note(&id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_tags(State(st): State<AppState>) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let list = tokio::task::spawn_blocking(move || core.list_tags())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn list_trash(State(st): State<AppState>) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let list = tokio::task::spawn_blocking(move || core.list_trash())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn restore_note(
    State(st): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note = tokio::task::spawn_blocking(move || core.restore_note(&id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

pub async fn purge_note(
    State(st): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    tokio::task::spawn_blocking(move || core.purge_note(&id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_revisions(
    State(st): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let list = tokio::task::spawn_blocking(move || core.list_revisions(&id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn restore_revision(
    State(st): State<AppState>,
    Path((id, rev_id)): Path<(String, String)>,
    Json(input): Json<RestoreRevisionInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note = tokio::task::spawn_blocking(move || core.restore_revision(&id, &rev_id, input.base_version))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: Option<String>,
    pub limit: Option<usize>,
}

pub async fn search_notes(
    State(st): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let q = query.q.unwrap_or_default();
    let limit = query.limit.unwrap_or(50).min(100);
    let core = st.core.clone();
    let hits = tokio::task::spawn_blocking(move || core.search(&q, limit))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(hits))
}

pub async fn upload_attachment(
    State(st): State<AppState>,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, ApiError> {
    let mut file_name: Option<String> = None;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut is_e2ee = false;
    let mut enc_nonce: Option<String> = None;
    let mut orig_mime: Option<String> = None;
    let mut orig_is_image = false;
    let mut orig_name_field: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| CoreError::InvalidInput(format!("解析上传表单失败: {e}")))?
    {
        match field.name() {
            Some("e2ee") => {
                let v = field.text().await.unwrap_or_default();
                is_e2ee = v == "1" || v == "true";
            }
            Some("enc_nonce") => {
                enc_nonce = Some(field.text().await.unwrap_or_default());
            }
            Some("orig_mime") => {
                orig_mime = Some(field.text().await.unwrap_or_default());
            }
            Some("orig_is_image") => {
                let v = field.text().await.unwrap_or_default();
                orig_is_image = v == "1" || v == "true";
            }
            Some("orig_name") => {
                orig_name_field = Some(field.text().await.unwrap_or_default());
            }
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

    let bytes = file_bytes.ok_or_else(|| CoreError::InvalidInput("缺少 file 字段".into()))?;
    let name = orig_name_field
        .filter(|s| !s.trim().is_empty())
        .or(file_name)
        .unwrap_or_else(|| "upload.bin".to_string());
    let core = st.core.clone();
    let meta = tokio::task::spawn_blocking(move || {
        if is_e2ee {
            let nonce = enc_nonce.ok_or_else(|| CoreError::InvalidInput("E2EE 上传缺少 enc_nonce".into()))?;
            let mime = orig_mime.unwrap_or_else(|| "application/octet-stream".into());
            core.save_e2ee_attachment(&name, &mime, orig_is_image, &nonce, &bytes)
        } else {
            core.save_attachment(&name, &bytes)
        }
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    Ok((StatusCode::CREATED, Json(meta)))
}

#[derive(Deserialize)]
pub struct AttachmentQuery {
    pub w: Option<u32>,
}

pub async fn get_attachment(
    State(st): State<AppState>,
    req_headers: HeaderMap,
    Path(sha256): Path<String>,
    Query(query): Query<AttachmentQuery>,
) -> Result<Response, ApiError> {
    serve_attachment_response(
        &st,
        &req_headers,
        &sha256,
        query.w,
        "private, max-age=31536000, immutable",
    )
    .await
}

pub(crate) async fn serve_attachment_response(
    st: &AppState,
    req_headers: &HeaderMap,
    sha256: &str,
    width: Option<u32>,
    cache_control: &'static str,
) -> Result<Response, ApiError> {
    let bucket_tag = match width {
        Some(w) if w <= 256 => "w256",
        Some(_) => "w1200",
        None => "raw",
    };
    let etag_val = format!("\"{sha256}-{bucket_tag}-v2\"");

    if let Some(inm) = req_headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) {
        let matched = inm
            .split(',')
            .map(str::trim)
            .any(|tag| tag == "*" || tag == etag_val || tag.trim_start_matches("W/") == etag_val);
        if matched {
            let core_check = st.core.clone();
            let sha_check = sha256.to_string();
            tokio::task::spawn_blocking(move || core_check.get_attachment_meta(&sha_check))
                .await
                .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

            let mut headers = HeaderMap::new();
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
            if let Ok(v) = HeaderValue::from_str(&etag_val) {
                headers.insert(header::ETAG, v);
            }
            return Ok((StatusCode::NOT_MODIFIED, headers).into_response());
        }
    }

    let core = st.core.clone();
    let sha_owned = sha256.to_string();
    let (meta, bytes, is_thumb) =
        tokio::task::spawn_blocking(move || core.read_attachment(&sha_owned, width))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    if let Ok(v) = HeaderValue::from_str(&etag_val) {
        headers.insert(header::ETAG, v);
    }
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );

    if meta.e2ee {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment"),
        );
        headers.insert("X-Motely-E2EE", HeaderValue::from_static("1"));
        if let Some(nonce) = &meta.enc_nonce {
            if let Ok(v) = HeaderValue::from_str(nonce) {
                headers.insert("X-Motely-Nonce", v);
            }
        }
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; sandbox"),
        );
    } else if meta.is_image {
        let ct = if is_thumb {
            motely_core::detect_image_mime(&bytes, "image/jpeg")
        } else {
            meta.mime.as_str()
        };
        if let Ok(v) = HeaderValue::from_str(ct) {
            headers.insert(header::CONTENT_TYPE, v);
        }
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("inline"),
        );
    } else {
        // 一切非安全位图（PDF/ZIP/SVG/HTML/文档）强制附件下载 + sandbox CSP
        let ct = HeaderValue::from_str(&meta.mime)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
        headers.insert(header::CONTENT_TYPE, ct);
        let safe_ascii = meta
            .orig_name
            .replace(['"', '\\', '\r', '\n'], "_");
        let disp = format!("attachment; filename=\"{safe_ascii}\"");
        if let Ok(v) = HeaderValue::from_str(&disp) {
            headers.insert(header::CONTENT_DISPOSITION, v);
        } else {
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment"),
            );
        }
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; sandbox"),
        );
    }

    Ok((StatusCode::OK, headers, Body::from(bytes)).into_response())
}
