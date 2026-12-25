use std::path::PathBuf;

use axum::extract::DefaultBodyLimit;
use axum::http::{Extensions, HeaderMap, StatusCode, Version};
use axum::middleware as axum_mw;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use tower_http::compression::predicate::{DefaultPredicate, Predicate};
use tower_http::compression::CompressionLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use motely_auth::pairing::PairingManager;
use motely_auth::ratelimit::LoginRateLimiter;
use motely_auth::setup::SetupTokenManager;
use motely_core::MotelyCore;

use crate::captcha::CaptchaManager;
use crate::middleware::{require_auth, security_headers};
use crate::routes::{self, auth, drop, family, mcp, ops, share, updates, vault, AppState};

pub fn build_router(
    core: MotelyCore,
    web_dir: Option<PathBuf>,
    setup_tokens: SetupTokenManager,
    public_domain: Option<String>,
) -> Router {
    let state = AppState {
        core,
        setup_tokens,
        rate_limiter: LoginRateLimiter::new(),
        captcha: CaptchaManager::new(),
        pairing: PairingManager::new(),
        pending_totp: Default::default(),
        public_domain,
    };

    let upload_limit = crate::demo::direct_upload_body_limit();
    let chunk_limit = crate::demo::chunk_body_limit();
    let restore_limit = crate::demo::restore_body_limit();

    // 公开认证/引导/速记写路由（不受 session 中间件拦截）
    let public_api = Router::new()
        .route("/api/health", get(routes::health))
        .route("/api/auth/status", get(auth::auth_status))
        .route("/api/auth/captcha", get(auth::issue_captcha))
        .route("/api/auth/captcha/verify", post(auth::verify_captcha))
        .route("/api/setup/verify-token", post(auth::setup_verify_token))
        .route("/api/setup/finish", post(auth::setup_finish))
        .route("/api/auth/passphrase", post(auth::login_passphrase))
        .route("/api/auth/recovery", post(auth::login_recovery))
        .route("/api/pair/start", post(auth::pair_start))
        .route("/api/pair/:id/poll", get(auth::pair_poll))
        .route("/api/capture", post(auth::append_capture))
        .route("/api/share/:token", get(share::get_public_share))
        .route(
            "/api/share/:token/a/:sha256",
            get(share::get_public_share_attachment),
        )
        .route("/api/drop-share/:token", get(drop::get_public_drop_share))
        .route(
            "/api/drop-share/:token/download",
            get(drop::download_public_drop_share),
        )
        .route("/api/updates/*file", get(updates::serve_update_file))
        .route("/api/family/invites/:id", get(family::get_public_invite))
        .route("/api/family/join", post(family::join_family))
        .route("/api/demo/reset", post(crate::demo::http_reset))
        .route("/mcp", post(mcp::mcp_endpoint).options(mcp::mcp_options))
        .with_state(state.clone());

    // 受保护核心路由：必须持有有效设备会话 Cookie
    let protected_api = Router::new()
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/auth/step-up", post(auth::step_up))
        .route("/api/auth/passphrase/change", post(auth::change_passphrase))
        .route("/api/auth/totp/setup", post(auth::totp_setup))
        .route("/api/auth/totp/confirm", post(auth::totp_confirm))
        .route("/api/auth/totp/disable", post(auth::totp_disable))
        .route("/api/pair/lookup", post(auth::pair_lookup))
        .route("/api/pair/approve", post(auth::pair_approve))
        .route("/api/devices", get(auth::get_devices))
        .route("/api/devices/:id", delete(auth::remove_device))
        .route("/api/recovery/status", get(auth::recovery_status))
        .route("/api/recovery/regenerate", post(auth::recovery_regenerate))
        .route(
            "/api/capture-tokens",
            get(auth::get_capture_tokens).post(auth::add_capture_token),
        )
        .route("/api/capture-tokens/:id", delete(auth::remove_capture_token))
        .route(
            "/api/mcp-tokens",
            get(mcp::get_mcp_tokens).post(mcp::add_mcp_token),
        )
        .route("/api/mcp-tokens/:id", delete(mcp::remove_mcp_token))
        .route(
            "/api/mcp-grants",
            get(mcp::get_mcp_grants).delete(mcp::revoke_all_shared_mcp_grants),
        )
        .route("/api/mcp-grants/:id", delete(mcp::remove_mcp_grant))
        .route(
            "/api/notes/:id/ai-grant",
            post(mcp::create_note_grant).delete(mcp::revoke_note_grants),
        )
        .route(
            "/api/notes/:id/share",
            get(share::get_note_share)
                .post(share::upsert_note_share)
                .delete(share::revoke_note_share),
        )
        .route("/api/shares", get(share::list_active_shares))
        .route("/api/shares/:id", delete(share::revoke_share_by_id))
        .route("/api/audit", get(auth::get_audit_log))
        .route("/api/me/profile", patch(family::update_my_profile))
        .route("/api/family/overview", get(family::get_family_overview))
        .route("/api/family/config", patch(family::patch_family_config))
        .route(
            "/api/family/invites",
            get(family::get_family_invites).post(family::post_family_invite),
        )
        .route("/api/family/invites/:id", delete(family::delete_family_invite))
        .route("/api/family/members/:id", patch(family::patch_family_member))
        .route(
            "/api/family/members/:id/reset-passphrase",
            post(family::reset_member_passphrase),
        )
        .route("/api/system/doctor", get(ops::system_doctor))
        .route("/api/system/verify-blobs", post(ops::verify_blobs))
        .route("/api/export", get(ops::export_zip))
        .route(
            "/api/backups",
            get(ops::list_backups).post(ops::create_backup),
        )
        .route(
            "/api/backups/restore",
            post(ops::restore_upload_backup).layer(DefaultBodyLimit::max(restore_limit)),
        )
        .route(
            "/api/backups/:name",
            get(ops::download_backup).delete(ops::delete_backup),
        )
        .route("/api/backups/:name/restore", post(ops::restore_server_backup))
        .route(
            "/api/notebooks",
            get(routes::list_notebooks).post(routes::create_notebook),
        )
        .route(
            "/api/notebooks/:id",
            put(routes::rename_notebook).delete(routes::delete_notebook),
        )
        .route(
            "/api/groups",
            get(routes::list_groups).post(routes::create_group),
        )
        .route("/api/groups/reorder", post(routes::reorder_groups))
        .route(
            "/api/groups/:id",
            patch(routes::update_group).delete(routes::delete_group),
        )
        .route("/api/tags", get(routes::list_tags))
        .route("/api/bootstrap", get(routes::bootstrap))
        .route("/api/trash", get(routes::list_trash))
        .route("/api/notes", get(routes::list_notes).post(routes::create_note))
        .route(
            "/api/notes/:id",
            get(routes::get_note)
                .patch(routes::update_note)
                .delete(routes::delete_note),
        )
        .route("/api/notes/:id/lock", post(vault::lock_note))
        .route("/api/notes/:id/unlock", post(vault::unlock_note))
        .route("/api/notes/:id/restore", post(routes::restore_note))
        .route("/api/notes/:id/purge", delete(routes::purge_note))
        .route("/api/notes/:id/revisions", get(routes::list_revisions))
        .route(
            "/api/notes/:id/revisions/:rev_id/restore",
            post(routes::restore_revision),
        )
        .route("/api/sync/pull", get(routes::sync::sync_pull))
        .route("/api/sync/push", post(routes::sync::sync_push))
        .route("/api/vault/keys", get(vault::get_vault_keys).put(vault::update_vault_keys))
        .route("/api/vault/init", post(vault::init_vault))
        .route(
            "/api/vault/items",
            get(vault::list_vault_items).post(vault::create_vault_item),
        )
        .route(
            "/api/vault/items/:id",
            put(vault::update_vault_item).delete(vault::delete_vault_item),
        )
        .route("/api/vault/items/:id/restore", post(vault::restore_vault_item))
        .route("/api/vault/items/:id/purge", delete(vault::purge_vault_item))
        .route("/api/vault/items/:id/revisions", get(vault::list_vault_revisions))
        .route("/api/search", get(routes::search_notes))
        .route(
            "/api/attachments",
            post(routes::upload_attachment).layer(DefaultBodyLimit::max(upload_limit)),
        )
        .route("/api/attachments/:sha256/meta", get(vault::get_attachment_meta))
        .route("/a/:sha256", get(routes::get_attachment))
        .route("/api/uploads/init", post(drop::init_chunked_upload))
        .route(
            "/api/uploads/:upload_id/chunks/:index",
            put(drop::upload_chunk).layer(DefaultBodyLimit::max(chunk_limit)),
        )
        .route("/api/uploads/:upload_id/complete", post(drop::complete_chunked_upload))
        .route("/api/uploads/:upload_id", delete(drop::cancel_chunked_upload))
        .route(
            "/api/drop",
            get(drop::list_drop).post(drop::upload_drop_direct).layer(DefaultBodyLimit::max(upload_limit)),
        )
        .route("/api/drop/purge-expired", post(drop::purge_expired_drop))
        .route("/api/drop/from-attachment", post(drop::copy_attachment_to_drop))
        .route(
            "/api/drop/:id",
            axum::routing::patch(drop::update_drop).delete(drop::delete_drop),
        )
        .route("/api/drop/:id/download", get(drop::download_drop))
        .route("/api/drop/:id/to-attachment", post(drop::copy_drop_to_attachment))
        .route(
            "/api/drop/:id/share",
            get(drop::get_drop_share)
                .post(drop::create_drop_share)
                .delete(drop::revoke_drop_share),
        )
        .layer(axum_mw::from_fn_with_state(state.clone(), require_auth))
        .with_state(state);

    let api = public_api.merge(protected_api);

    let app = if let Some(dir) = web_dir.filter(|d| d.exists()) {
        let index = dir.join("index.html");
        api.fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)))
    } else {
        api
    };

    let compression = CompressionLayer::new().compress_when(
        DefaultPredicate::new().and(
            |status: StatusCode, _ver: Version, headers: &HeaderMap, _ext: &Extensions| {
                status != StatusCode::PARTIAL_CONTENT
                    && !headers.contains_key("x-motely-no-compress")
                    && !headers.contains_key(axum::http::header::ACCEPT_RANGES)
            },
        ),
    );

    app.layer(axum_mw::from_fn(security_headers))
        .layer(compression)
        .layer(TraceLayer::new_for_http())
}
