//! 增量同步 HTTP 接口：GET /api/sync/pull 与 POST /api/sync/push

use axum::extract::{Extension, Query, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use motely_auth::audit::record_audit_for_user;
use motely_core::model::CoreError;
use motely_core::sync::SyncPushRequest;

use crate::middleware::AuthedSession;
use crate::routes::auth::client_ip;
use crate::routes::{ApiError, AppState};

#[derive(Debug, Deserialize)]
pub struct SyncPullQuery {
    #[serde(default)]
    pub note_since: i64,
    #[serde(default)]
    pub vault_since: i64,
    #[serde(default)]
    pub group_since: i64,
    pub limit: Option<usize>,
}

/// 增量拉取笔记与保险库自指定游标之后的变更（含墓碑）
pub async fn sync_pull(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    Query(q): Query<SyncPullQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let res = tokio::task::spawn_blocking(move || {
        core.sync_pull_for_user(&uid, is_owner, q.note_since, q.vault_since, q.group_since, q.limit)
    })
    .await
    .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;
    Ok(Json(res))
}

/// 批量推送离线队列及多端变更，并返回应用结果与版本冲突报告
pub async fn sync_push(
    State(st): State<AppState>,
    Extension(session): Extension<AuthedSession>,
    headers: HeaderMap,
    Json(req): Json<SyncPushRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let core = st.core.clone();
    let uid = session.user_id.clone();
    let is_owner = session.is_owner();
    let res = tokio::task::spawn_blocking(move || core.sync_push_for_user(&uid, is_owner, req))
        .await
        .map_err(|e| CoreError::Io(std::io::Error::new(std::io::ErrorKind::Other, e)))??;

    if !res.applied.is_empty() || !res.conflicts.is_empty() {
        let ip = client_ip(&headers);
        let msg = format!(
            "增量同步推送：应用 {} 项，冲突 {} 项",
            res.applied.len(),
            res.conflicts.len()
        );
        if let Ok(db) = st.core.db().lock() {
            let _ = record_audit_for_user(
                db.conn(),
                Some(&session.user_id),
                &msg,
                Some(&session.device_id),
                Some(&ip),
                res.conflicts.is_empty(),
            );
        }
    }

    Ok(Json(res))
}
