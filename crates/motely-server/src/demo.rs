//! 公开演示模式（`MOTELY_DEMO=1`）。
//!
//! 面向一台小规格公网机器（例如 2 vCPU / 2 GB）上的只读体验实例：
//! 自动初始化固定口令、灌入示例笔记、按 UTC 日期每晚重置，并限制上传体积
//! 与会破坏共享账号的操作。口令是公开的，不能用来存放真实数据。

use std::cell::Cell;
use std::fs;
use std::io;
use std::path::Path;
use std::time::Duration;

use chrono::{Datelike, Utc};
use motely_auth::family::ensure_owner_user;
use motely_auth::is_initialized;
use motely_auth::passphrase::hash_passphrase;
use motely_auth::setup::generate_and_store_recovery_codes_for_user;
use motely_core::model::{CoreError, CreateNoteInput, OWNER_USER_ID};
use motely_core::MotelyCore;
use rusqlite::params;
use serde_json::{json, Value};

use crate::routes::AppState;

pub const DEFAULT_PASSPHRASE: &str = "motely-demo";
pub const SEED_VERSION: &str = "1";
pub const BANNER_MESSAGE: &str =
    "这是公开演示实例。数据每晚 UTC 00:00 重置，请勿存放真实笔记、密码或私人文件。";

const DEFAULT_MAX_UPLOAD: u64 = 8 * 1024 * 1024;
const MAX_UPLOAD_CAP: u64 = 32 * 1024 * 1024;
const DIRECT_UPLOAD_DEFAULT: usize = 50 * 1024 * 1024;
const CHUNK_UPLOAD_DEFAULT: usize = 8 * 1024 * 1024;
const RESTORE_UPLOAD_DEFAULT: usize = 512 * 1024 * 1024;

#[cfg(test)]
thread_local! {
    static FORCE_DEMO: Cell<Option<bool>> = const { Cell::new(None) };
}

#[derive(Debug)]
pub struct DemoError(pub String);

impl std::fmt::Display for DemoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for DemoError {}

impl From<CoreError> for DemoError {
    fn from(value: CoreError) -> Self {
        Self(value.to_string())
    }
}

impl From<io::Error> for DemoError {
    fn from(value: io::Error) -> Self {
        Self(value.to_string())
    }
}

impl From<rusqlite::Error> for DemoError {
    fn from(value: rusqlite::Error) -> Self {
        Self(value.to_string())
    }
}

impl From<motely_auth::AuthError> for DemoError {
    fn from(value: motely_auth::AuthError) -> Self {
        Self(value.to_string())
    }
}

fn env_flag(name: &str) -> bool {
    matches!(
        std::env::var(name).ok().as_deref().map(str::trim),
        Some("1") | Some("true") | Some("TRUE") | Some("yes") | Some("YES") | Some("on") | Some("ON")
    )
}

pub fn enabled() -> bool {
    #[cfg(test)]
    {
        if let Some(forced) = FORCE_DEMO.with(|c| c.get()) {
            return forced;
        }
    }
    env_flag("MOTELY_DEMO")
}

pub fn passphrase() -> String {
    std::env::var("MOTELY_DEMO_PASSPHRASE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| s.chars().count() >= 8)
        .unwrap_or_else(|| DEFAULT_PASSPHRASE.to_string())
}

pub fn max_upload_bytes() -> u64 {
    let requested = std::env::var("MOTELY_DEMO_MAX_UPLOAD_BYTES")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(DEFAULT_MAX_UPLOAD);
    requested.min(MAX_UPLOAD_CAP)
}

/// 启动时打一条日志。上传上限由 `drop_max_bytes` 在每次请求时读取，避免运行中改环境变量。
pub fn apply_runtime_limits() {
    if enabled() {
        tracing::info!(
            bytes = max_upload_bytes(),
            "demo mode upload cap"
        );
    }
}

pub fn direct_upload_body_limit() -> usize {
    if enabled() {
        (max_upload_bytes() as usize).saturating_add(256 * 1024)
    } else {
        DIRECT_UPLOAD_DEFAULT
    }
}

pub fn chunk_body_limit() -> usize {
    if enabled() {
        (max_upload_bytes() as usize).min(CHUNK_UPLOAD_DEFAULT)
    } else {
        CHUNK_UPLOAD_DEFAULT
    }
}

pub fn restore_body_limit() -> usize {
    if enabled() {
        1024 * 1024
    } else {
        RESTORE_UPLOAD_DEFAULT
    }
}

pub fn reject_demo(action: &str) -> Result<(), CoreError> {
    if enabled() {
        Err(CoreError::Forbidden(format!(
            "公开演示实例不允许{action}。数据会在 UTC 午夜自动恢复，请勿存放真实内容。"
        )))
    } else {
        Ok(())
    }
}

pub fn status_fields() -> Value {
    if !enabled() {
        return json!({ "demo": false });
    }
    json!({
        "demo": true,
        "demo_passphrase": passphrase(),
        "demo_username": "owner",
        "demo_max_upload_bytes": max_upload_bytes(),
        "demo_message": BANNER_MESSAGE,
        "demo_resets": "daily-utc",
    })
}

fn marker_path(core: &MotelyCore, name: &str) -> std::path::PathBuf {
    core.data_dir().join(name)
}

fn today_utc() -> String {
    let d = Utc::now().date_naive();
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn write_marker(core: &MotelyCore, name: &str, contents: &str) -> Result<(), DemoError> {
    fs::write(marker_path(core, name), contents)?;
    Ok(())
}

pub fn init_identity(core: &MotelyCore) -> Result<(), DemoError> {
    let pass = passphrase();
    if pass.chars().count() < 8 {
        return Err(DemoError("演示口令至少 8 位".into()));
    }
    let hash = hash_passphrase(&pass)?;
    let now = Utc::now().timestamp_millis();
    let mut db = core
        .db()
        .lock()
        .map_err(|_| DemoError("数据库锁失败".into()))?;
    if is_initialized(db.conn())? {
        return Ok(());
    }
    let tx = db.conn_mut().transaction()?;
    tx.execute(
        "INSERT INTO auth_config (id, passphrase_hash, totp_secret_enc, totp_enabled, updated_at)
         VALUES (1, ?1, NULL, 0, ?2)",
        params![&hash, now],
    )?;
    ensure_owner_user(&tx, &hash, None, false)?;
    tx.execute(
        "UPDATE users SET display_name = '演示访客', username = 'owner' WHERE id = 'owner'",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

fn clear_dir(dir: &Path) -> io::Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    for ent in fs::read_dir(dir)? {
        let ent = ent?;
        let path = ent.path();
        if path.is_dir() {
            fs::remove_dir_all(path)?;
        } else {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn sample_notes(pass: &str, max_bytes: u64) -> Vec<CreateNoteInput> {
    let mb = (max_bytes / (1024 * 1024)).max(1);
    vec![
        CreateNoteInput {
            notebook_id: Some("inbox".into()),
            group_id: None,
            title: "欢迎来到 Motely 公开演示".into(),
            pinned: true,
            visibility: Some("private".into()),
            body_md: format!(
                "\
这是 **Motely（私笺）** 的公开演示，方便在安装自己的服务器之前先看看写作、检索和保险库的界面。

- 访问口令：`{pass}`（用户名 `owner`，单人实例登录时不用填用户名）
- 数据每晚 **UTC 00:00** 清空并恢复成这几篇示例笔记
- 不能修改口令、不能停用账号、不能用备份覆盖整库
- 单个上传不超过 **{mb} MB**
- 请不要写入真实笔记、密码或私人文件

自托管与发布说明见仓库文档：<https://github.com/cuakerlab/Motely>

#演示 #入门
"
            ),
        },
        CreateNoteInput {
            notebook_id: Some("work".into()),
            group_id: None,
            title: "示例：一周工作备忘".into(),
            pinned: false,
            visibility: Some("private".into()),
            body_md: "\
## 本周

- [ ] 把家里的 Motely 指到内网地址
- [x] 用手机浏览器打开同一条笔记
- [ ] 给备份口令找一个离线存放的地方

检索可以试 `#演示`，或者 `in:工作`。

```bash
docker compose pull && docker compose up -d
```

#演示 #工作
"
            .into(),
        },
        CreateNoteInput {
            notebook_id: Some("life".into()),
            group_id: None,
            title: "示例：生活清单".into(),
            pinned: false,
            visibility: Some("private".into()),
            body_md: "\
周末想做的小事：

1. 把旧笔记本里的三篇摘录搬过来
2. 试一次中转站，在两台设备之间丢一个小文件
3. 确认演示实例里没有留下自己的内容

#演示 #生活
"
            .into(),
        },
        CreateNoteInput {
            notebook_id: Some("read".into()),
            group_id: None,
            title: "示例：阅读摘录".into(),
            pinned: false,
            visibility: Some("private".into()),
            body_md: "\
> 笔记应该留在自己的机器上，密钥也是。

Motely 把数据库做成 SQLCipher 全库加密，附件按块做 AES-GCM。演示实例只为了看界面，加密同样开着，但口令是公开的，所以没有保密性。

#演示 #阅读
"
            .into(),
        },
    ]
}

pub fn reset_content(core: &MotelyCore) -> Result<(), DemoError> {
    init_identity(core)?;
    {
        let mut db = core
            .db()
            .lock()
            .map_err(|_| DemoError("数据库锁失败".into()))?;
        let tx = db.conn_mut().transaction()?;
        tx.execute_batch(
            "DELETE FROM note_attachments;
             DELETE FROM note_tags;
             DELETE FROM note_revisions;
             DELETE FROM blocks_fts;
             DELETE FROM note_shares;
             DELETE FROM notes;
             DELETE FROM attachment_owners;
             DELETE FROM attachments;
             DELETE FROM vault_revisions;
             DELETE FROM vault_items;
             DELETE FROM vault_wrapped_keys;
             DELETE FROM drop_shares;
             DELETE FROM drop_files;
             DELETE FROM mcp_note_grants;
             DELETE FROM mcp_tokens;
             DELETE FROM capture_tokens;
             DELETE FROM family_invites;
             DELETE FROM sessions;
             DELETE FROM devices;
             DELETE FROM credentials;
             DELETE FROM audit_log;
             DELETE FROM users WHERE id != 'owner';",
        )?;
        let now = Utc::now().timestamp_millis();
        tx.execute(
            "UPDATE family_config SET enabled = 0, family_name = '协作空间', updated_at = ?1 WHERE id = 1",
            params![now],
        )?;
        let _codes = generate_and_store_recovery_codes_for_user(&tx, OWNER_USER_ID, 10)?;
        tx.commit()?;
    }

    clear_dir(&core.data_dir().join("attachments"))?;
    clear_dir(&core.data_dir().join("cache"))?;
    clear_dir(&core.drop_dir())?;
    clear_dir(&core.uploads_tmp_dir())?;

    let notes = sample_notes(&passphrase(), max_upload_bytes());
    for note in notes {
        core.create_note(note)?;
    }
    write_marker(core, ".demo-seed-version", SEED_VERSION)?;
    write_marker(core, ".demo-last-reset", &today_utc())?;
    Ok(())
}

pub fn ensure_ready(core: &MotelyCore) -> Result<(), DemoError> {
    init_identity(core)?;
    let current = fs::read_to_string(marker_path(core, ".demo-seed-version")).unwrap_or_default();
    if current.trim() != SEED_VERSION {
        reset_content(core)?;
    } else if fs::read_to_string(marker_path(core, ".demo-last-reset"))
        .unwrap_or_default()
        .trim()
        .is_empty()
    {
        write_marker(core, ".demo-last-reset", &today_utc())?;
    }
    Ok(())
}

pub fn reset_if_new_utc_day(core: &MotelyCore) -> Result<bool, DemoError> {
    let today = today_utc();
    let last = fs::read_to_string(marker_path(core, ".demo-last-reset")).unwrap_or_default();
    if last.trim() == today {
        return Ok(false);
    }
    reset_content(core)?;
    Ok(true)
}

pub fn spawn_scheduler(core: MotelyCore) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(15 * 60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        ticker.tick().await;
        loop {
            ticker.tick().await;
            let worker = core.clone();
            match tokio::task::spawn_blocking(move || reset_if_new_utc_day(&worker)).await {
                Ok(Ok(true)) => tracing::info!("demo instance reset for the new UTC day"),
                Ok(Ok(false)) => {}
                Ok(Err(e)) => tracing::error!("demo daily reset failed: {e}"),
                Err(e) => tracing::error!("demo daily reset task failed: {e}"),
            }
        }
    });
}

pub async fn http_reset(
    headers: axum::http::HeaderMap,
    axum::extract::State(st): axum::extract::State<AppState>,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    use axum::Json;

    if !enabled() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "演示重置接口未启用" })),
        )
            .into_response();
    }
    let expected = std::env::var("MOTELY_DEMO_RESET_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let Some(expected) = expected else {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": "未配置 MOTELY_DEMO_RESET_TOKEN。实例会在 UTC 日期变化时自行重置。"
            })),
        )
            .into_response();
    };
    let provided = headers
        .get("x-motely-demo-reset")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();
    if provided != expected {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "演示重置令牌不正确" })),
        )
            .into_response();
    }
    let core = st.core.clone();
    match tokio::task::spawn_blocking(move || reset_content(&core)).await {
        Ok(Ok(())) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "reset": true })),
        )
            .into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use motely_core::model::OWNER_USER_ID;

    #[test]
    fn reject_demo_follows_thread_override() {
        FORCE_DEMO.with(|c| c.set(Some(false)));
        assert!(!enabled());
        assert!(reject_demo("修改访问口令").is_ok());
        assert_eq!(direct_upload_body_limit(), DIRECT_UPLOAD_DEFAULT);
        FORCE_DEMO.with(|c| c.set(Some(true)));
        assert!(enabled());
        assert!(reject_demo("修改访问口令").is_err());
        assert!(max_upload_bytes() <= MAX_UPLOAD_CAP);
        assert!(direct_upload_body_limit() <= MAX_UPLOAD_CAP as usize + 256 * 1024);
        FORCE_DEMO.with(|c| c.set(None));
    }

    #[test]
    fn reset_restores_sample_notes_and_skips_same_utc_day() {
        let dir = tempfile::tempdir().unwrap();
        let core = MotelyCore::open(dir.path(), None).unwrap();
        reset_content(&core).unwrap();
        let notes = core
            .list_notes_for_user(OWNER_USER_ID, true, None, None, false, None, None)
            .unwrap();
        assert!(notes.len() >= 4);
        assert!(notes.iter().any(|n| n.title.contains("公开演示")));

        core.create_note(CreateNoteInput {
            notebook_id: Some("inbox".into()),
            group_id: None,
            title: "临时笔记不应过夜".into(),
            body_md: "会被重置清掉".into(),
            pinned: false,
            visibility: None,
        })
        .unwrap();

        assert!(!reset_if_new_utc_day(&core).unwrap());
        let still = core
            .list_notes_for_user(OWNER_USER_ID, true, None, None, false, None, None)
            .unwrap();
        assert!(still.iter().any(|n| n.title == "临时笔记不应过夜"));

        fs::write(dir.path().join(".demo-last-reset"), "2000-01-01").unwrap();
        assert!(reset_if_new_utc_day(&core).unwrap());
        let restored = core
            .list_notes_for_user(OWNER_USER_ID, true, None, None, false, None, None)
            .unwrap();
        assert!(restored.iter().all(|n| n.title != "临时笔记不应过夜"));
        assert!(restored.iter().any(|n| n.title.contains("公开演示")));
    }
}
