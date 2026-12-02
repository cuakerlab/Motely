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
    Doctor {
        /// 重建所有非 E2EE 图片缩略图缓存
        #[arg(long)]
        rebuild_thumbs: bool,
        /// 清理超过指定天数的明文历史版本快照
        #[arg(long)]
        prune_revisions_days: Option<i64>,
    },
    /// 不启动服务，离线导出全部未上锁笔记与附件（兼容 Obsidian 目录结构）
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
    /// 生成一致性加密备份快照（支持 SQLCipher 快照、age 公钥或独立口令加密）
    Backup {
        /// 备份输出目录（默认 <data_dir>/backups）
        #[arg(long)]
        out: Option<PathBuf>,
        /// 使用系统 `age` 工具以公钥封装快照
        #[arg(long, env = "MOTELY_AGE_RECIPIENT")]
        age_recipient: Option<String>,
        /// 使用 Argon2id + AES-256-GCM 独立口令封装快照（生成 .motelybak）
        #[arg(long, env = "MOTELY_BACKUP_PASSPHRASE")]
        passphrase: Option<String>,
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
        Command::Doctor {
            rebuild_thumbs,
            prune_revisions_days,
        } => {
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            if rebuild_thumbs {
                let rebuilt = core.rebuild_thumbnails()?;
                eprintln!("[motely] rebuilt thumbnails for {rebuilt} inline images");
            }
            if let Some(days) = prune_revisions_days {
                let pruned = core.prune_old_revisions(days)?;
                eprintln!("[motely] pruned {pruned} note revisions older than {days} days");
            }
            let report = core.doctor()?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Command::Export { offline: _, out } => {
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            let summary = core.export_obsidian_dir(&out)?;
            println!(
                "exported {} notes, {} attachments (skipped {} locked notes) to {}",
                summary.notes_exported,
                summary.attachments_exported,
                summary.skipped_locked,
                out.display()
            );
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
        Command::Backup {
            out,
            age_recipient,
            passphrase,
        } => {
            if age_recipient.is_some() && passphrase.is_some() {
                return Err("请勿同时指定 --age-recipient 与 --passphrase".into());
            }
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            let dest_dir = out.unwrap_or_else(|| cli.data_dir.join("backups"));
            let (snap_path, manifest) = core.backup_database(&dest_dir)?;

            if let Some(recipient) = age_recipient {
                let age_path = PathBuf::from(format!("{}.age", snap_path.display()));
                let status = std::process::Command::new("age")
                    .args([
                        "-r",
                        recipient.trim(),
                        "-o",
                        &age_path.to_string_lossy(),
                        &snap_path.to_string_lossy(),
                    ])
                    .status();
                match status {
                    Ok(st) if st.success() => {
                        let _ = std::fs::remove_file(&snap_path);
                        println!(
                            "backup complete (age encrypted): {} (notes: {}, locked: {}, vault: {})",
                            age_path.display(),
                            manifest.notes_count,
                            manifest.locked_notes_count,
                            manifest.vault_items_count
                        );
                    }
                    Ok(st) => {
                        let _ = std::fs::remove_file(&snap_path);
                        return Err(format!("age 加密失败，退出码: {st}").into());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        let _ = std::fs::remove_file(&snap_path);
                        return Err("未检测到系统 `age` 命令；请先安装 age（如 brew install age）或改用 --passphrase 加密备份".into());
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&snap_path);
                        return Err(e.into());
                    }
                }
            } else if let Some(pass) = passphrase {
                if pass.trim().is_empty() {
                    let _ = std::fs::remove_file(&snap_path);
                    return Err("备份口令不能为空".into());
                }
                let salt = motely_auth::passphrase::random_salt_16();
                let key_32 = motely_auth::passphrase::derive_backup_key_32(pass.trim(), &salt)?;
                let bak_path = PathBuf::from(format!("{}.motelybak", snap_path.display()));
                motely_core::ops::encrypt_backup_file(&snap_path, &bak_path, &key_32, &salt)?;
                let _ = std::fs::remove_file(&snap_path);
                println!(
                    "backup complete (Argon2id + AES-256-GCM): {} (notes: {}, locked: {}, vault: {})",
                    bak_path.display(),
                    manifest.notes_count,
                    manifest.locked_notes_count,
                    manifest.vault_items_count
                );
            } else {
                println!(
                    "backup complete (SQLCipher snapshot): {} (notes: {}, locked: {}, vault: {})",
                    snap_path.display(),
                    manifest.notes_count,
                    manifest.locked_notes_count,
                    manifest.vault_items_count
                );
            }
            println!("[motely] note: storage.key is NOT included in backups; store your storage key separately.");
        }
    }

    Ok(())
}
