use std::path::{Path as StdPath, PathBuf};

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};

use crate::routes::AppState;

const ALLOWED_EXTENSIONS: &[&str] = &[
    ".tar.gz",
    ".appimage",
    ".sha256",
    ".json",
    ".gz",
    ".zip",
    ".sig",
    ".dmg",
    ".exe",
    ".msi",
    ".deb",
    ".rpm",
    ".hap",
];

fn has_allowed_extension(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    ALLOWED_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

fn validate_update_rel_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_start_matches('/');
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.contains('\\') {
        return None;
    }

    let mut clean = PathBuf::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return None;
        }
        if !seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return None;
        }
        clean.push(seg);
    }

    if !has_allowed_extension(trimmed) {
        return None;
    }
    Some(clean)
}

fn content_type_and_cache(rel_path: &str) -> (&'static str, &'static str) {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".json") {
        ("application/json; charset=utf-8", "no-store")
    } else if lower.ends_with(".sig") || lower.ends_with(".sha256") {
        ("text/plain; charset=utf-8", "no-store")
    } else {
        ("application/octet-stream", "public, max-age=300")
    }
}

/// 在 `$DATA/updates` 下安全解析只读更新文件（拦截目录穿越、隐藏文件、非法后缀与软链逃逸）
pub(crate) fn resolve_update_file(updates_dir: &StdPath, raw_rel: &str) -> Option<PathBuf> {
    let rel = validate_update_rel_path(raw_rel)?;
    let root = std::fs::canonicalize(updates_dir).ok()?;
    let candidate = std::fs::canonicalize(root.join(&rel)).ok()?;
    if !candidate.starts_with(&root) {
        return None;
    }
    let meta = std::fs::metadata(&candidate).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(candidate)
}

pub async fn serve_update_file(
    State(st): State<AppState>,
    Path(file): Path<String>,
) -> Response {
    let updates_dir = st.core.data_dir().join("updates");
    let raw_rel = file.trim().trim_start_matches('/').to_string();
    let Some(target) = resolve_update_file(&updates_dir, &raw_rel) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let bytes = match tokio::fs::read(&target).await {
        Ok(b) => b,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };

    let (ct, cache) = content_type_and_cache(&raw_rel);
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );

    if ct == "application/octet-stream" {
        if let Some(name) = target.file_name().and_then(|s| s.to_str()) {
            if let Ok(disp) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, disp);
            }
        }
    }

    (StatusCode::OK, headers, Body::from(bytes)).into_response()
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
    fn validate_and_resolve_update_files() {
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path();
        let updates_dir = data_dir.join("updates");

        // 目录尚不存在时应返回 None
        assert!(resolve_update_file(&updates_dir, "latest.json").is_none());

        std::fs::create_dir_all(updates_dir.join("macos")).unwrap();
        std::fs::write(updates_dir.join("latest.json"), br#"{"version":"0.2.1"}"#).unwrap();
        std::fs::write(updates_dir.join("macos/Motely.app.tar.gz"), b"tarbytes").unwrap();
        std::fs::write(updates_dir.join("macos/Motely.app.tar.gz.sig"), b"sig").unwrap();
        std::fs::write(updates_dir.join(".hidden.json"), b"{}").unwrap();
        std::fs::write(updates_dir.join("notes.db"), b"sqlite").unwrap();
        std::fs::write(data_dir.join("storage.key"), b"secret").unwrap();

        assert!(resolve_update_file(&updates_dir, "latest.json").is_some());
        assert!(resolve_update_file(&updates_dir, "/macos/Motely.app.tar.gz").is_some());
        assert!(resolve_update_file(&updates_dir, "macos/Motely.app.tar.gz.sig").is_some());

        // 安全拦截：目录穿越、隐藏文件、非法后缀
        assert!(resolve_update_file(&updates_dir, "../storage.key").is_none());
        assert!(resolve_update_file(&updates_dir, "macos/../../storage.key").is_none());
        assert!(resolve_update_file(&updates_dir, ".hidden.json").is_none());
        assert!(resolve_update_file(&updates_dir, "notes.db").is_none());
        assert!(resolve_update_file(&updates_dir, r"macos\Motely.app.tar.gz").is_none());
    }

    #[tokio::test]
    async fn router_serves_updates_and_rejects_traversal() {
        let tmp = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(tmp.path(), None).unwrap();
        let updates_dir = core.data_dir().join("updates");
        std::fs::create_dir_all(&updates_dir).unwrap();
        std::fs::write(updates_dir.join("latest.json"), br#"{"version":"0.2.1"}"#).unwrap();
        std::fs::write(updates_dir.join("motely-0.2.1.tar.gz"), b"pkg").unwrap();
        std::fs::write(updates_dir.join("secret.db"), b"db").unwrap();

        let router = crate::router::build_router(core, None, SetupTokenManager::new(), None);

        let res_json = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/updates/latest.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_json.status(), StatusCode::OK);
        assert_eq!(
            res_json.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/json; charset=utf-8"
        );
        let body = to_bytes(res_json.into_body(), 4096).await.unwrap();
        assert_eq!(body.as_ref(), br#"{"version":"0.2.1"}"#);

        let res_tar = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/updates/motely-0.2.1.tar.gz")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_tar.status(), StatusCode::OK);
        assert_eq!(
            res_tar.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/octet-stream"
        );

        let res_db = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/updates/secret.db")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_db.status(), StatusCode::NOT_FOUND);

        let res_trav = router
            .oneshot(
                Request::builder()
                    .uri("/api/updates/../storage.key")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_trav.status(), StatusCode::NOT_FOUND);
    }
}
