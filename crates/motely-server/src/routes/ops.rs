use std::io::Write;

use axum::body::Body;
use axum::extract::{Extension, Multipart, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::Utc;
use serde::Deserialize;

use motely_auth::audit::record_audit_for_user;
use motely_auth::passphrase::{derive_backup_key_32, random_salt_16};
use motely_auth::session::is_step_up_valid;
use motely_core::crypto::StorageKey;
use motely_core::model::CoreError;
use motely_core::ops::validate_backup_filename;

use crate::middleware::AuthedSession;
use crate::routes::auth::{client_ip, step_up_required, STEP_UP_WINDOW_SECS};
use crate::routes::{ApiError, AppState};

fn require_owner(session: &AuthedSession) -> Result<(), ApiError> {
    if !session.is_owner() {
        return Err(ApiError(CoreError::Forbidden(
            "仅空间管理员可执行系统维护或全量备份操作".into(),
        )));
    }
    Ok(())
}

pub async fn system_doctor(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let core = st.core.clone();
    let report = tokio::task::spawn_blocking(move || core.doctor())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(report))
}

pub async fn verify_blobs(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let core = st.core.clone();
    let report = tokio::task::spawn_blocking(move || core.verify_all_blobs())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(report))
}

pub async fn export_zip(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }

    let core = st.core.clone();
    let uid = session.user_id.clone();
    let (zip_bytes, summary) =
        tokio::task::spawn_blocking(move || core.export_obsidian_zip_bytes_for_user(&uid))
            .await
            .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!(
                "导出 Obsidian 兼容 ZIP（{} 篇笔记，{} 个附件，跳过 {} 篇私密笔记）",
                summary.notes_exported, summary.attachments_exported, summary.skipped_locked
            ),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    let date = Utc::now().format("%Y%m%d-%H%M%S");
    let mut res_headers = HeaderMap::new();
    res_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    res_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    if let Ok(disp) = HeaderValue::from_str(&format!("attachment; filename=\"motely-export-{date}.zip\"")) {
        res_headers.insert(header::CONTENT_DISPOSITION, disp);
    }
    Ok((StatusCode::OK, res_headers, Body::from(zip_bytes)).into_response())
}

pub async fn list_backups(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
) -> Result<impl IntoResponse, ApiError> {
    require_owner(&session)?;
    let core = st.core.clone();
    let items = tokio::task::spawn_blocking(move || core.list_backups())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(items))
}

#[derive(Deserialize)]
pub struct CreateBackupRequest {
    pub passphrase: String,
    pub include_attachments: Option<bool>,
}

pub async fn create_backup(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<CreateBackupRequest>,
) -> Result<Response, ApiError> {
    require_owner(&session)?;
    crate::demo::reject_demo("创建会占满磁盘的全量备份")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }

    let pass = req.passphrase.trim().to_string();
    if pass.chars().count() < 12 {
        return Err(CoreError::InvalidInput("备份加密口令至少需要 12 个字符".into()).into());
    }
    let include_attachments = req.include_attachments.unwrap_or(true);
    let core = st.core.clone();

    let (bak_path, manifest) = tokio::task::spawn_blocking(move || -> Result<_, CoreError> {
        let salt = random_salt_16();
        let key_32 = derive_backup_key_32(&pass, &salt)
            .map_err(|e| CoreError::Crypto(e.to_string()))?;
        let bak_dir = core.backups_dir();
        core.create_encrypted_bundle(&bak_dir, include_attachments, salt, key_32)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let name = bak_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("backup.motelybak")
        .to_string();
    let meta = std::fs::metadata(&bak_path).map_err(CoreError::Io)?;
    let info = motely_core::ops::BackupFileInfo {
        name: name.clone(),
        kind: if include_attachments { "mbk2" } else { "mbk1" }.to_string(),
        size: meta.len(),
        modified_at: Utc::now().timestamp_millis(),
        restorable_in_web: true,
    };

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!(
                "创建全量加密备份 {name}（{} 篇笔记，{} 个附件，含附件={}）",
                manifest.notes_count, manifest.attachments_count, include_attachments
            ),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "file": info,
            "manifest": manifest,
        })),
    )
        .into_response())
}

pub async fn download_backup(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(name): Path<String>,
) -> Result<Response, ApiError> {
    require_owner(&session)?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    validate_backup_filename(&name)?;

    let path = st.core.backups_dir().join(&name);
    if !path.is_file() {
        return Err(CoreError::NotFound(format!("备份文件不存在: {name}")).into());
    }

    let bytes = tokio::fs::read(&path).await.map_err(CoreError::Io)?;
    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!("下载加密备份 {name}"),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    let mut res_headers = HeaderMap::new();
    res_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    res_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    if let Ok(disp) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
        res_headers.insert(header::CONTENT_DISPOSITION, disp);
    }
    Ok((StatusCode::OK, res_headers, Body::from(bytes)).into_response())
}

pub async fn delete_backup(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(name): Path<String>,
) -> Result<Response, ApiError> {
    require_owner(&session)?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    validate_backup_filename(&name)?;

    let core = st.core.clone();
    let del_name = name.clone();
    tokio::task::spawn_blocking(move || core.delete_backup(&del_name))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!("删除服务器备份 {name}"),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }

    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
pub struct RestoreServerBackupRequest {
    pub passphrase: Option<String>,
    pub storage_key_hex: Option<String>,
}

pub async fn restore_server_backup(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Path(name): Path<String>,
    Json(req): Json<RestoreServerBackupRequest>,
) -> Result<Response, ApiError> {
    require_owner(&session)?;
    crate::demo::reject_demo("从备份恢复")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }
    validate_backup_filename(&name)?;
    if name.ends_with(".age") {
        return Err(CoreError::InvalidInput(
            ".age 备份需用离线私钥解密后上传，或在服务器执行 motely restore --age-identity <私钥文件>"
                .into(),
        )
        .into());
    }

    let path = st.core.backups_dir().join(&name);
    let summary = run_restore(
        &st,
        &session,
        &headers,
        path,
        req.passphrase,
        req.storage_key_hex,
        &format!("服务器备份 {name}"),
    )
    .await?;
    Ok((StatusCode::OK, Json(summary)).into_response())
}

pub async fn restore_upload_backup(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    require_owner(&session)?;
    crate::demo::reject_demo("从备份恢复")?;
    if !is_step_up_valid(session.last_step_up_at, STEP_UP_WINDOW_SECS) {
        return Ok(step_up_required());
    }

    let mut passphrase: Option<String> = None;
    let mut storage_key_hex: Option<String> = None;
    let mut orig_name = String::from("uploaded.motelybak");

    let stage_dir = st.core.data_dir().join("cache");
    std::fs::create_dir_all(&stage_dir).map_err(CoreError::Io)?;
    let tmp_path = stage_dir.join(format!(
        "upload-restore-{}.tmp",
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let mut has_file = false;

    let parse_res: Result<(), ApiError> = async {
        while let Some(mut field) = multipart
            .next_field()
            .await
            .map_err(|e| CoreError::InvalidInput(format!("解析恢复上传表单失败: {e}")))?
        {
            match field.name() {
                Some("passphrase") => {
                    let v = field.text().await.unwrap_or_default();
                    if !v.trim().is_empty() {
                        passphrase = Some(v);
                    }
                }
                Some("storage_key_hex") => {
                    let v = field.text().await.unwrap_or_default();
                    if !v.trim().is_empty() {
                        storage_key_hex = Some(v);
                    }
                }
                Some("file") => {
                    if let Some(fname) = field.file_name() {
                        orig_name = fname.to_string();
                    }
                    if orig_name.ends_with(".age") {
                        return Err(CoreError::InvalidInput(
                            "Web 端不接收离线私钥；请先在本机执行 age -d -i backup.key 还原后再上传，或使用服务器 motely restore 命令"
                                .into(),
                        )
                        .into());
                    }
                    let mut f = std::io::BufWriter::new(
                        std::fs::File::create(&tmp_path).map_err(CoreError::Io)?,
                    );
                    while let Some(chunk) = field
                        .chunk()
                        .await
                        .map_err(|e| CoreError::InvalidInput(format!("读取上传文件分块失败: {e}")))?
                    {
                        f.write_all(&chunk).map_err(CoreError::Io)?;
                    }
                    f.flush().map_err(CoreError::Io)?;
                    has_file = true;
                }
                _ => {}
            }
        }
        Ok(())
    }
    .await;

    if let Err(e) = parse_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e);
    }
    if !has_file {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::InvalidInput("请选择要恢复的备份文件".into()).into());
    }

    let res = run_restore(
        &st,
        &session,
        &headers,
        tmp_path.clone(),
        passphrase,
        storage_key_hex,
        &format!("上传文件 {orig_name}"),
    )
    .await;
    let _ = std::fs::remove_file(&tmp_path);
    let summary = res?;
    Ok((StatusCode::OK, Json(summary)).into_response())
}

async fn run_restore(
    st: &AppState,
    session: &AuthedSession,
    headers: &HeaderMap,
    path: std::path::PathBuf,
    passphrase: Option<String>,
    storage_key_hex: Option<String>,
    label: &str,
) -> Result<motely_core::ops::RestoreSummary, ApiError> {
    let storage_key_override = match storage_key_hex.as_deref().map(str::trim) {
        Some(h) if !h.is_empty() => Some(StorageKey::from_hex(h)?),
        _ => None,
    };

    let core = st.core.clone();
    let pass_opt = passphrase.and_then(|p| {
        let t = p.trim().to_string();
        (!t.is_empty()).then_some(t)
    });

    let summary = tokio::task::spawn_blocking(move || -> Result<_, CoreError> {
        core.restore_from_file(
            &path,
            |salt| {
                let pass = pass_opt
                    .as_deref()
                    .ok_or_else(|| CoreError::InvalidInput("恢复 .motelybak 加密备份需要提供备份口令".into()))?;
                derive_backup_key_32(pass, salt).map_err(|e| CoreError::Crypto(e.to_string()))
            },
            storage_key_override,
        )
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit_for_user(
            db.conn(),
            Some(&session.user_id),
            &format!(
                "从{label}恢复数据（{} 篇笔记，{} 个附件，自动留底 {}）",
                summary.notes_count, summary.attachments_restored, summary.pre_restore_snapshot
            ),
            Some(&session.device_id),
            Some(&ip),
            true,
        );
    }
    Ok(summary)
}
