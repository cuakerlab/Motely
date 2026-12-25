pub mod captcha;
pub mod demo;
pub mod middleware;
pub mod router;
pub mod routes;

use std::path::PathBuf;

use motely_auth::setup::SetupTokenManager;
use motely_core::MotelyCore;
pub use router::build_router;

pub async fn serve(
    listener: tokio::net::TcpListener,
    core: MotelyCore,
    web_dir: Option<PathBuf>,
    setup_tokens: SetupTokenManager,
    public_domain: Option<String>,
) -> std::io::Result<()> {
    let app = build_router(core, web_dir, setup_tokens, public_domain);
    axum::serve(listener, app).await
}
