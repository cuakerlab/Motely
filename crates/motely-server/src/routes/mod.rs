pub mod auth;
pub mod drop;
pub mod family;
pub mod mcp;
pub mod ops;
pub mod share;
pub mod sync;
pub mod updates;
pub mod vault;

use axum::body::Body;
use axum::extract::{Extension, Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::captcha::CaptchaManager;
use crate::middleware::AuthedSession;

use motely_auth::pairing::PairingManager;
use motely_auth::ratelimit::LoginRateLimiter;
use motely_auth::setup::SetupTokenManager;
use motely_core::model::{
    CoreError, CreateGroupInput, CreateNotebookInput, CreateNoteInput, RestoreRevisionInput,
    UpdateGroupInput, UpdateNoteInput, UpdateNotebookInput,
};
use motely_core::MotelyCore;

#[derive(Clone)]
pub struct AppState {
    pub core: MotelyCore,
    pub setup_tokens: SetupTokenManager,
    pub rate_limiter: LoginRateLimiter,
    pub captcha: CaptchaManager,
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
            CoreError::Forbidden(_) => (
                StatusCode::FORBIDDEN,
                json!({ "error": self.0.to_string(), "code": "FORBIDDEN" }),
            ),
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
    let mut body = json!({
        "ok": true,
        "service": "motely",
        "version": env!("CARGO_PKG_VERSION"),
    });
    if let Some(obj) = body.as_object_mut() {
        if let Some(extra) = crate::demo::status_fields().as_object() {
            for (k, v) in extra {
                obj.insert(k.clone(), v.clone());
            }
        }
    }
    Json(body)
}

pub async fn list_notebooks(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list = tokio::task::spawn_blocking(move || core.list_notebooks_for_user(&uid))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

/// 新建只属于调用者的笔记本。
pub async fn create_notebook(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Json(input): Json<CreateNotebookInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let notebook =
        tokio::task::spawn_blocking(move || core.create_notebook_for_user(&uid, input))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok((StatusCode::CREATED, Json(notebook)))
}

/// 删除自建笔记本，其中笔记回收到收件箱。
pub async fn delete_notebook(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    tokio::task::spawn_blocking(move || core.delete_notebook_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

/// 给默认笔记本改名（按用户保存）。
///
/// 名字只影响调用者自己的侧边栏；`{"name": null}` 或空串表示恢复默认名
pub async fn rename_notebook(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
    Json(input): Json<UpdateNotebookInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let notebook = tokio::task::spawn_blocking(move || {
        core.rename_notebook_for_user(&uid, &id, input.name.as_deref())
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(notebook))
}

/// 首屏聚合接口：一次返回笔记列表、笔记本与标签。
///
/// 客户端与服务端之间隔着跨洋链路，每个 HTTP 请求都要付一次 TLS 握手
/// 加上 frp 隧道建连的开销。首屏原本要并发打三个查询，合成一次之后
/// 能明显缩短「正在同步你的笔记」骨架屏停留的时间。
pub async fn bootstrap(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let (notes, notebooks, tags, groups) = tokio::task::spawn_blocking(move || {
        let notes = core.list_notes_for_user(&uid, is_owner, None, None, false, None, None)?;
        let notebooks = core.list_notebooks_for_user(&uid)?;
        let tags = core.list_tags_for_user(&uid)?;
        let groups = core.list_all_groups_for_user(&uid)?;
        Ok::<_, CoreError>((notes, notebooks, tags, groups))
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(json!({
        "notes": notes,
        "notebooks": notebooks,
        "tags": tags,
        "groups": groups,
    })))
}

#[derive(Deserialize)]
pub struct ListNotesQuery {
    pub notebook: Option<String>,
    pub tag: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    pub scope: Option<String>,
    /// 分组过滤：缺省 = 不过滤；`none` / 空串 = 只看未分组；其余 = 指定分组 ID
    pub group: Option<String>,
}

pub async fn list_notes(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Query(q): Query<ListNotesQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    // group 参数三态：None（不过滤）/ Some(None)（未分组）/ Some(Some(id))（指定分组）
    let group_owned = q.group.clone();
    let list = tokio::task::spawn_blocking(move || {
        let group_filter: Option<Option<&str>> = match group_owned.as_deref() {
            None => None,
            Some(g) if g.is_empty() || g == "none" => Some(None),
            Some(g) => Some(Some(g)),
        };
        core.list_notes_for_user(
            &uid,
            is_owner,
            q.notebook.as_deref(),
            q.tag.as_deref(),
            q.pinned,
            q.scope.as_deref(),
            group_filter,
        )
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

/// 列出全部分组（侧边栏用）
pub async fn list_groups(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list = tokio::task::spawn_blocking(move || core.list_all_groups_for_user(&uid))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn create_group(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Json(input): Json<CreateGroupInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let group = tokio::task::spawn_blocking(move || core.create_group_for_user(&uid, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok((StatusCode::CREATED, Json(group)))
}

pub async fn update_group(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
    Json(input): Json<UpdateGroupInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let group = tokio::task::spawn_blocking(move || core.update_group_for_user(&uid, &id, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(group))
}

pub async fn delete_group(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    tokio::task::spawn_blocking(move || core.delete_group_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ReorderGroupsInput {
    pub notebook_id: String,
    pub ids: Vec<String>,
}

pub async fn reorder_groups(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Json(input): Json<ReorderGroupsInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    tokio::task::spawn_blocking(move || {
        core.reorder_groups_for_user(&uid, &input.notebook_id, &input.ids)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn create_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Json(input): Json<CreateNoteInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note = tokio::task::spawn_blocking(move || core.create_note_for_user(&uid, is_owner, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok((StatusCode::CREATED, Json(note)))
}

pub async fn get_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note = tokio::task::spawn_blocking(move || core.get_note_for_user(&uid, is_owner, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

pub async fn update_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
    Json(input): Json<UpdateNoteInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note =
        tokio::task::spawn_blocking(move || core.update_note_for_user(&uid, is_owner, &id, input))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

pub async fn delete_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    tokio::task::spawn_blocking(move || core.delete_note_for_user(&uid, is_owner, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_tags(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list = tokio::task::spawn_blocking(move || core.list_tags_for_user(&uid))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn list_trash(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list = tokio::task::spawn_blocking(move || core.list_trash_for_user(&uid))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn restore_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note =
        tokio::task::spawn_blocking(move || core.restore_note_for_user(&uid, is_owner, &id))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(note))
}

pub async fn purge_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    tokio::task::spawn_blocking(move || core.purge_note_for_user(&uid, is_owner, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_revisions(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list = tokio::task::spawn_blocking(move || core.list_revisions_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn restore_revision(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path((id, rev_id)): Path<(String, String)>,
    Json(input): Json<RestoreRevisionInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note = tokio::task::spawn_blocking(move || {
        core.restore_revision_for_user(&uid, is_owner, &id, &rev_id, input.base_version)
    })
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
    Extension(session): Extension<AuthedSession>,
    Query(query): Query<SearchQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let q = query.q.unwrap_or_default();
    let limit = query.limit.unwrap_or(50).min(100);
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let hits = tokio::task::spawn_blocking(move || core.search_for_user(&uid, &q, limit))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(hits))
}

pub async fn upload_attachment(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    let mut file_name: Option<String> = None;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut is_e2ee = false;
    let mut enc_nonce: Option<String> = None;
    let mut orig_mime: Option<String> = None;
    let mut orig_is_image = false;
    let mut orig_name_field: Option<String> = None;
    let mut expected_sha: Option<String> = None;
    let mut expected_size: Option<u64> = None;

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
            Some("expected_sha256") => {
                expected_sha = Some(field.text().await.unwrap_or_default());
            }
            Some("expected_size") => {
                if let Ok(v) = field.text().await.unwrap_or_default().trim().parse::<u64>() {
                    expected_size = Some(v);
                }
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
    if bytes.len() as u64 > drop::attachment_max_bytes() {
        return Err(CoreError::InvalidInput("附件体积超出上限".into()).into());
    }
    let (exp_sha, exp_size) =
        drop::extract_expected_integrity(&headers, expected_sha.as_deref(), expected_size)?;
    let name = orig_name_field
        .filter(|s| !s.trim().is_empty())
        .or(file_name)
        .unwrap_or_else(|| "upload.bin".to_string());
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let res = tokio::task::spawn_blocking(move || {
        core.save_attachment_from_reader_for_user(
            &uid,
            &name,
            std::io::Cursor::new(bytes),
            exp_size,
            exp_sha.as_deref(),
            is_e2ee,
            enc_nonce.as_deref(),
            orig_mime.as_deref(),
            orig_is_image,
        )
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))?;

    match res {
        Ok(meta) => Ok((StatusCode::CREATED, Json(meta)).into_response()),
        Err(CoreError::InvalidInput(msg)) if msg.contains("校验失败") => Ok(drop::unprocessable(msg)),
        Err(other) => Err(other.into()),
    }
}

#[derive(Deserialize)]
pub struct AttachmentQuery {
    pub w: Option<u32>,
}

pub async fn get_attachment(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    req_headers: HeaderMap,
    Path(sha256): Path<String>,
    Query(query): Query<AttachmentQuery>,
) -> Result<Response, ApiError> {
    let core_chk = st.core.clone();
    let uid = session.user_id.clone();
    let sha_chk = sha256.clone();
    let allowed = tokio::task::spawn_blocking(move || core_chk.can_user_access_attachment(&uid, &sha_chk))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    if !allowed {
        return Err(CoreError::NotFound(format!("附件不存在: {sha256}")).into());
    }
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

    // 原文件下载走流式 Range 解密 + X-Motely-SHA256 校验头，避免大附件占用过多内存并支持断点续传
    if width.is_none() {
        let core_meta = st.core.clone();
        let sha_owned = sha256.to_string();
        let meta = tokio::task::spawn_blocking(move || core_meta.get_attachment_meta(&sha_owned))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
        let enc_path = st.core.blobs().attachment_path(sha256)?;
        let (ct, disp, extra) = if meta.e2ee {
            let mut ex = vec![
                ("X-Motely-E2EE", "1".to_string()),
                ("Content-Security-Policy", "default-src 'none'; sandbox".to_string()),
            ];
            if let Some(nonce) = meta.enc_nonce {
                ex.push(("X-Motely-Nonce", nonce));
            }
            ("application/octet-stream".to_string(), "attachment".to_string(), ex)
        } else if meta.is_image {
            (meta.mime.clone(), "inline".to_string(), Vec::new())
        } else {
            let safe_ascii = meta.orig_name.replace(['"', '\\', '\r', '\n'], "_");
            (
                meta.mime.clone(),
                format!("attachment; filename=\"{safe_ascii}\""),
                vec![("Content-Security-Policy", "default-src 'none'; sandbox".to_string())],
            )
        };
        let (resp, _) = drop::stream_encrypted_file_response(
            st.core.storage_key(),
            enc_path,
            meta.sha256,
            ct,
            disp,
            cache_control,
            Some(etag_val),
            extra,
            req_headers,
        )
        .await?;
        return Ok(resp);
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
