use std::net::SocketAddr;
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use motely_auth::is_initialized;
use motely_auth::setup::SetupTokenManager;
use motely_core::crypto::StorageKey;
use motely_core::MotelyCore;
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "motely", version, about = "Motely（私笺）—— CuakerLab（歘客实验室）出品，专为你一人而设的自托管加密笔记服务")]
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
    /// 公开演示实例维护（需要 MOTELY_DEMO=1）
    Demo {
        #[command(subcommand)]
        action: DemoAction,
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
    /// 生成一致性加密备份快照（支持 SQLCipher 快照、age 公钥或独立口令全量加密）
    Backup {
        /// 备份输出目录（默认 <data_dir>/backups）
        #[arg(long)]
        out: Option<PathBuf>,
        /// 使用系统 `age` 工具以公钥封装数据库快照
        #[arg(long, env = "MOTELY_AGE_RECIPIENT")]
        age_recipient: Option<String>,
        /// 使用 Argon2id + AES-256-GCM 独立口令封装全量加密备份（.motelybak）
        #[arg(long, env = "MOTELY_BACKUP_PASSPHRASE")]
        passphrase: Option<String>,
        /// 仅备份数据库快照，不包含附件（配合 --passphrase 生成 MBK1 格式）
        #[arg(long)]
        db_only: bool,
    },
    /// 从备份文件（.motelybak / .age / .db）校验并恢复数据（恢复前自动留底快照）
    Restore {
        /// 备份文件路径
        #[arg(long)]
        file: PathBuf,
        /// 解密 .motelybak 所需的独立备份口令
        #[arg(long, env = "MOTELY_BACKUP_PASSPHRASE")]
        passphrase: Option<String>,
        /// 解密 .age 备份所需的 age 私钥文件（如 backup.key）
        #[arg(long, env = "MOTELY_AGE_IDENTITY")]
        age_identity: Option<PathBuf>,
        /// 跨服务器恢复时填写原服务器的 64 位 Hex storage.key
        #[arg(long)]
        backup_storage_key: Option<String>,
        /// 跳过二次确认直接执行恢复
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum AuthAction {
    Reset,
}

#[derive(Subcommand)]
enum DemoAction {
    /// 立即清空演示数据并重新灌入示例笔记。服务正在运行时请改用 POST /api/demo/reset
    Reset {
        /// 跳过确认
        #[arg(long)]
        yes: bool,
    },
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

            if motely_server::demo::enabled() {
                motely_server::demo::apply_runtime_limits();
                motely_server::demo::ensure_ready(&core)?;
                motely_server::demo::spawn_scheduler(core.clone());
                eprintln!(
                    "[motely] demo mode on (passphrase: {}, upload cap: {} bytes, reset: daily UTC)",
                    motely_server::demo::passphrase(),
                    motely_server::demo::max_upload_bytes()
                );
            }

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
            let core_gc = core.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30 * 60));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    ticker.tick().await;
                    let c = core_gc.clone();
                    if let Ok(Ok(purged)) =
                        tokio::task::spawn_blocking(move || c.purge_expired_drop_files()).await
                    {
                        if purged > 0 {
                            tracing::info!("purged {purged} expired drop files");
                        }
                    }
                }
            });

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
            if motely_server::demo::enabled() {
                return Err("演示模式禁止 motely auth reset（会清掉公开演示口令）。".into());
            }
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
            db_only,
        } => {
            if age_recipient.is_some() && passphrase.is_some() {
                return Err("请勿同时指定 --age-recipient 与 --passphrase".into());
            }
            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            let dest_dir = out.unwrap_or_else(|| cli.data_dir.join("backups"));

            if let Some(recipient) = age_recipient {
                let (snap_path, manifest) = core.backup_database(&dest_dir)?;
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
                    return Err("备份口令不能为空".into());
                }
                let salt = motely_auth::passphrase::random_salt_16();
                let key_32 = motely_auth::passphrase::derive_backup_key_32(pass.trim(), &salt)?;
                let (bak_path, manifest) =
                    core.create_encrypted_bundle(&dest_dir, !db_only, salt, key_32)?;
                let kind_label = if db_only { "MBK1 db-only" } else { "MBK2 full" };
                println!(
                    "backup complete ({kind_label}, Argon2id + AES-256-GCM): {} (notes: {}, locked: {}, vault: {}, attachments: {})",
                    bak_path.display(),
                    manifest.notes_count,
                    manifest.locked_notes_count,
                    manifest.vault_items_count,
                    manifest.attachments_count
                );
            } else {
                let (snap_path, manifest) = core.backup_database(&dest_dir)?;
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
        Command::Demo { action } => {
            if !motely_server::demo::enabled() {
                return Err("请设置 MOTELY_DEMO=1 后再执行 motely demo。".into());
            }
            match action {
                DemoAction::Reset { yes } => {
                    if !yes {
                        return Err("该操作会清空演示数据。确认后加 --yes。服务在跑时请改用 POST /api/demo/reset，避免两个进程同时写数据库。".into());
                    }
                    let core = MotelyCore::open(&cli.data_dir, key_override)?;
                    motely_server::demo::reset_content(&core)?;
                    println!("demo data reset");
                }
            }
        }
        Command::Restore {
            file,
            passphrase,
            age_identity,
            backup_storage_key,
            yes,
        } => {
            if motely_server::demo::enabled() {
                return Err("演示模式禁止从备份恢复。".into());
            }
            if !file.is_file() {
                return Err(format!("备份文件不存在: {}", file.display()).into());
            }
            if !yes {
                use std::io::{IsTerminal, Write};
                if !std::io::stdin().is_terminal() {
                    return Err("恢复操作会覆盖当前数据库；非交互模式下请添加 --yes 参数确认".into());
                }
                eprint!(
                    "即将从 {} 恢复数据（恢复前会自动保留当前数据库快照），确认继续？[y/N]: ",
                    file.display()
                );
                let _ = std::io::stderr().flush();
                let mut line = String::new();
                std::io::stdin().read_line(&mut line)?;
                let ans = line.trim().to_ascii_lowercase();
                if ans != "y" && ans != "yes" {
                    println!("已取消恢复。");
                    return Ok(());
                }
            }

            let core = MotelyCore::open(&cli.data_dir, key_override)?;
            let override_key = match backup_storage_key.as_deref().map(str::trim) {
                Some(h) if !h.is_empty() => Some(StorageKey::from_hex(h)?),
                _ => None,
            };

            let mut age_tmp_path: Option<PathBuf> = None;
            let is_age = file
                .file_name()
                .and_then(|s| s.to_str())
                .map(|n| n.ends_with(".age"))
                .unwrap_or(false);

            let restore_target = if is_age {
                let id_path = age_identity.ok_or_else(|| {
                    "恢复 .age 备份必须通过 --age-identity <私钥文件> 指定解密私钥"
                })?;
                if !id_path.is_file() {
                    return Err(format!("age 私钥文件不存在: {}", id_path.display()).into());
                }
                let nanos = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                let tmp = std::env::temp_dir().join(format!(
                    "motely-age-restore-{}-{nanos}.db",
                    std::process::id()
                ));
                let status = std::process::Command::new("age")
                    .args([
                        "-d",
                        "-i",
                        &id_path.to_string_lossy(),
                        "-o",
                        &tmp.to_string_lossy(),
                        &file.to_string_lossy(),
                    ])
                    .status();
                match status {
                    Ok(st) if st.success() => {
                        age_tmp_path = Some(tmp.clone());
                        tmp
                    }
                    Ok(st) => {
                        let _ = std::fs::remove_file(&tmp);
                        return Err(format!("age 解密失败，退出码: {st}").into());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        let _ = std::fs::remove_file(&tmp);
                        return Err("未检测到系统 `age` 命令，无法解密 .age 备份".into());
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&tmp);
                        return Err(e.into());
                    }
                }
            } else {
                file.clone()
            };

            let pass_opt = passphrase.and_then(|p| {
                let t = p.trim().to_string();
                (!t.is_empty()).then_some(t)
            });

            let res = core.restore_from_file(
                &restore_target,
                |salt| {
                    let pass = pass_opt.as_deref().ok_or_else(|| {
                        motely_core::model::CoreError::InvalidInput(
                            "恢复 .motelybak 加密备份请通过 --passphrase 或 MOTELY_BACKUP_PASSPHRASE 提供口令".into(),
                        )
                    })?;
                    motely_auth::passphrase::derive_backup_key_32(pass, salt)
                        .map_err(|e| motely_core::model::CoreError::Crypto(e.to_string()))
                },
                override_key,
            );

            if let Some(tmp) = age_tmp_path {
                let _ = std::fs::remove_file(tmp);
            }

            let summary = res?;
            println!(
                "restore complete (format: {}): {} notes, {} locked notes, {} vault items, {} attachments restored",
                summary.format,
                summary.notes_count,
                summary.locked_notes_count,
                summary.vault_items_count,
                summary.attachments_restored
            );
            println!(
                "[motely] pre-restore snapshot saved: {}/backups/{}",
                cli.data_dir.display(),
                summary.pre_restore_snapshot
            );
            if summary.storage_key_updated {
                println!("[motely] storage.key updated to match restored backup.");
            }
        }
    }

    Ok(())
}
