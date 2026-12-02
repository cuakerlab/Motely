use axum::body::Body;
use axum::extract::{Extension, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::Utc;

use motely_auth::audit::record_audit;
use motely_auth::session::is_step_up_valid;
use motely_core::model::CoreError;

use crate::middleware::AuthedSession;
use crate::routes::auth::{client_ip, step_up_required, STEP_UP_WINDOW_SECS};
use crate::routes::{ApiError, AppState};

pub async fn system_doctor(State(st): State<AppState>) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let report = tokio::task::spawn_blocking(move || core.doctor())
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
    let (zip_bytes, summary) = tokio::task::spawn_blocking(move || core.export_obsidian_zip_bytes())
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    let ip = client_ip(&headers);
    if let Ok(db) = st.core.db().lock() {
        let _ = record_audit(
            db.conn(),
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
