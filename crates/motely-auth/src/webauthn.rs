use serde::{Deserialize, Serialize};

/// M2 阶段接入 webauthn-rs，用于在 HTTPS / Tailscale / localhost 下按需叠加本机快捷登录
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasskeyDescriptor {
    pub id: String,
    pub name: String,
    pub prf_enabled: bool,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}
