use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use motely_auth::audit::record_audit_for_user;
use motely_auth::session::is_step_up_valid;
use motely_core::model::{
    CoreError, LockNoteInput, UnlockNoteInput, UpsertVaultItemInput, VaultInitInput,
    VaultWrappedKey,
};

use crate::middleware::AuthedSession;
use crate::routes::auth::{client_ip, step_up_required, STEP_UP_WINDOW_SECS};
use crate::routes::{ApiError, AppState};

pub async fn get_vault_keys(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let (keys, item_count) = tokio::task::spawn_blocking(move || {
        let keys = core.get_vault_keys_for_user(&uid)?;
        let item_count = core.count_vault_items_for_user(&uid)?;
        Ok::<_, CoreError>((keys, item_count))
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let initialized = !keys.is_empty();
    Ok(Json(json!({
        "initialized": initialized,
        "keys": keys,
        "item_count": item_count,
    })))
}

pub async fn init_vault(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(input): Json<VaultInitInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let keys = tokio::task::spawn_blocking(move || core.init_vault_for_user(&uid, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            "初始化零知识密码保险库",
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({ "initialized": true, "keys": keys })),
    ))
}

#[derive(Deserialize)]
pub struct UpdateVaultKeysReq {
    pub keys: Vec<VaultWrappedKey>,
}

pub async fn update_vault_keys(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<UpdateVaultKeysReq>,
) -> Result<Response, ApiError> {
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let keys = tokio::task::spawn_blocking(move || core.replace_vault_keys_for_user(&uid, req.keys))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            "更新保险库密钥封装",
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    Ok(Json(json!({ "keys": keys })).into_response())
}

#[derive(Deserialize)]
pub struct ListVaultQuery {
    pub trash: Option<String>,
}

pub async fn list_vault_items(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Query(q): Query<ListVaultQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let only_deleted = q.trash.as_deref() == Some("1") || q.trash.as_deref() == Some("true");
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list =
        tokio::task::spawn_blocking(move || core.list_vault_items_for_user(&uid, only_deleted))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn create_vault_item(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Json(mut input): Json<UpsertVaultItemInput>,
) -> Result<impl IntoResponse, ApiError> {
    input.base_version = None;
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let rec = tokio::task::spawn_blocking(move || core.upsert_vault_item_for_user(&uid, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok((StatusCode::CREATED, Json(rec)))
}

pub async fn update_vault_item(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
    Json(mut input): Json<UpsertVaultItemInput>,
) -> Result<impl IntoResponse, ApiError> {
    input.id = Some(id);
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let rec = tokio::task::spawn_blocking(move || core.upsert_vault_item_for_user(&uid, input))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(rec))
}

pub async fn delete_vault_item(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    tokio::task::spawn_blocking(move || core.delete_vault_item_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn restore_vault_item(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let rec = tokio::task::spawn_blocking(move || core.restore_vault_item_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(rec))
}

pub async fn purge_vault_item(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    tokio::task::spawn_blocking(move || core.purge_vault_item_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_vault_revisions(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let list = tokio::task::spawn_blocking(move || core.list_vault_revisions_for_user(&uid, &id))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(list))
}

pub async fn lock_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<LockNoteInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note_id = id.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note = tokio::task::spawn_blocking(move || {
        core.lock_note_for_user(&uid, is_owner, &note_id, input)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!("上锁私密笔记 ({id})"),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    Ok(Json(note))
}

pub async fn unlock_note(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<UnlockNoteInput>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let note_id = id.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let note = tokio::task::spawn_blocking(move || {
        core.unlock_note_for_user(&uid, is_owner, &note_id, input)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!("解锁私密笔记 ({id})"),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    Ok(Json(note))
}

pub async fn get_attachment_meta(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Path(sha256): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let sha = sha256.clone();
    let meta = tokio::task::spawn_blocking(move || {
        if !core.can_user_access_attachment(&uid, &sha)? {
            return Err(CoreError::NotFound(format!("附件不存在: {sha}")));
        }
        core.get_attachment_meta(&sha)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(meta))
}
