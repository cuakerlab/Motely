use std::net::SocketAddr;
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use motely_auth::is_initialized;
use motely_auth::setup::SetupTokenManager;
use motely_core::crypto::StorageKey;
use motely_core::MotelyCore;
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "motely", version, about = "Motely（微记）—— 做减法的自托管笔记服务")]
struct Cli {
    /// 数据目录（存放 motely.db、attachments/、cache/、storage.key）
    #[arg(long, global = true, env = "MOTELY_DATA_DIR", default_value = "./data")]
    data_dir: PathBuf,

    /// 可选：64 位 hex 存储密钥（覆盖 data_dir/storage.key）
    #[arg(long, global = true, env = "MOTELY_STORAGE_KEY")]
    storage_key: Option<String>,

    #[command(subcommand)]
    cmd: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 启动 HTTP 服务
    Serve {
        /// 监听地址
        #[arg(long, env = "MOTELY_ADDR", default_value = "127.0.0.1:8080")]
        addr: SocketAddr,

        /// 对外访问域名（可选；未设置时自动从请求 Host 推断）
        #[arg(long, env = "MOTELY_DOMAIN")]
        domain: Option<String>,

        /// 前端构建产物目录（如 ./web/dist）
        #[arg(long, env = "MOTELY_WEB_DIR")]
        web_dir: Option<PathBuf>,
    },
    /// 自检数据库加密、完整性、FTS 索引与附件目录
    Doctor,
    /// 不启动服务，直接离线导出所有未上锁笔记为 Markdown 文件
    Export {
        #[arg(long)]
        offline: bool,
        #[arg(long, default_value = "./motely-export")]
        out: PathBuf,
    },
    /// 重置认证凭证（保留全部笔记、附件与保险库密文），重启服务将打印新初始化令牌
    Auth {
        #[command(subcommand)]
        action: AuthAction,
    },
    /// 生成一致性加密备份快照（M4 完善）
    Backup {
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum AuthAction {
    Reset,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let cli = Cli::parse();
    let key_override = match &cli.storage_key {
        Some(hex_str) => Some(StorageKey::from_hex(hex_str)?),
        None => None,
    };

    match cli.cmd {
        Command::Serve { addr, domain, web_dir } => {
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            let setup_tokens = SetupTokenManager::new();
            let clean_domain = domain.and_then(|d| {
                let trimmed = d
                    .trim()
                    .trim_start_matches("https://")
                    .trim_start_matches("http://")
                    .trim_end_matches('/')
                    .to_string();
                (!trimmed.is_empty()).then_some(trimmed)
            });

            let initialized = {
                let db = core.db().lock().unwrap();
                is_initialized(db.conn())?
            };
            if !initialized {
                let token = setup_tokens.current_or_create();
                eprintln!();
                eprintln!("[motely] ┌──────────────────────────────────────────────┐");
                eprintln!("[motely] │ SETUP TOKEN  {token}   (15 min) │");
                eprintln!("[motely] └──────────────────────────────────────────────┘");
                match &clean_domain {
                    Some(d) => eprintln!("[motely] open https://{d}/ (or http://{addr}/) to complete setup"),
                    None => eprintln!("[motely] open http://{addr}/ to complete setup"),
                }
                eprintln!();
            }

            let resolved_web = web_dir.or_else(|| {
                let d = PathBuf::from("./web/dist");
                d.exists().then_some(d)
            });
            let listener = tokio::net::TcpListener::bind(addr).await?;
            match &clean_domain {
                Some(d) => tracing::info!(
                    "motely listening on http://{addr} (domain: https://{d}, data: {})",
                    cli.data_dir.display()
                ),
                None => tracing::info!(
                    "motely listening on http://{addr} (data: {})",
                    cli.data_dir.display()
                ),
            }
            motely_server::serve(listener, core, resolved_web, setup_tokens, clean_domain).await?;
        }
        Command::Doctor => {
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            let report = core.doctor()?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Command::Export { offline: _, out } => {
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            std::fs::create_dir_all(&out)?;
            let notes = core.list_notes(None, None, false)?;
            let mut exported = 0usize;
            for sum in notes {
                if sum.is_locked {
                    continue;
                }
                let note = core.get_note(&sum.id)?;
                let safe_title: String = note
                    .title
                    .chars()
                    .map(|c| if matches!(c, '/' | '\\' | ':' | '\0') { '_' } else { c })
                    .collect();
                let filename = format!(
                    "{}_{}.md",
                    if safe_title.is_empty() { "untitled" } else { &safe_title },
                    &note.id[..8]
                );
                std::fs::write(out.join(filename), note.body_md)?;
                exported += 1;
            }
            println!("exported {exported} notes to {}", out.display());
        }
        Command::Auth { action: AuthAction::Reset } => {
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            {
                let db = core.db().lock().unwrap();
                motely_auth::reset_auth(db.conn())?;
            }
            println!("已清除全部登录口令、会话、Passkey 绑定与恢复码（笔记、附件和保险库密文完好保留）。");
            println!("请重新运行 `motely serve` 获取新的一次性 SETUP TOKEN 完成初始化。");
        }
        Command::Backup { out } => {
            let dest = out.unwrap_or_else(|| cli.data_dir.join("backups"));
            println!("motely backup: 目标目录 {}（age 非对称加密备份将在 M4 启用）", dest.display());
        }
    }

    Ok(())
}
