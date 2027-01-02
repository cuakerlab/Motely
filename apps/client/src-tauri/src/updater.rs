use std::cmp::Ordering;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::net::{
    load_client_config, normalize_update_source, normalize_update_url, save_client_config,
};
use crate::ClientState;

pub const DEFAULT_GITHUB_UPDATER_ENDPOINT: &str =
    "https://github.com/cuakerlab/Motely/releases/latest/download/latest.json";
pub const DEFAULT_GITHUB_RELEASE_API: &str =
    "https://api.github.com/repos/cuakerlab/Motely/releases/latest";
pub const DEFAULT_GITHUB_RELEASES_PAGE: &str =
    "https://github.com/cuakerlab/Motely/releases/latest";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateSettings {
    pub auto_check: bool,
    pub source: String,
    pub custom_url: Option<String>,
    pub skipped_version: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateSettingsPatch {
    pub auto_check: Option<bool>,
    pub source: Option<String>,
    pub custom_url: Option<String>,
    pub skipped_version: Option<String>,
    pub clear_skipped: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheckResult {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub mode: String, // "auto" | "manual" | "none"
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub download_url: Option<String>,
    pub release_url: Option<String>,
    pub source_used: Option<String>,
    pub skipped: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct UpdateProgressPayload {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
    percent: Option<u8>,
}

struct UpdatingGuard {
    flag: Arc<AtomicBool>,
}

impl UpdatingGuard {
    fn try_acquire(flag: Arc<AtomicBool>) -> Result<Self, String> {
        if flag
            .compare_exchange(false, true, AtomicOrdering::SeqCst, AtomicOrdering::SeqCst)
            .is_err()
        {
            return Err("正在执行升级下载与安装，请勿重复操作".into());
        }
        Ok(Self { flag })
    }
}

impl Drop for UpdatingGuard {
    fn drop(&mut self) {
        self.flag.store(false, AtomicOrdering::SeqCst);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SemVerParts {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Vec<String>,
}

fn parse_semver(raw: &str) -> SemVerParts {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let no_build = trimmed.split('+').next().unwrap_or("");
    let (core, pre_str) = match no_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (no_build, None),
    };
    let mut nums = core.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
    let major = nums.next().unwrap_or(0);
    let minor = nums.next().unwrap_or(0);
    let patch = nums.next().unwrap_or(0);
    let pre = pre_str
        .map(|s| {
            s.split('.')
                .filter(|seg| !seg.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    SemVerParts {
        major,
        minor,
        patch,
        pre,
    }
}

pub fn compare_semver(a: &str, b: &str) -> Ordering {
    let pa = parse_semver(a);
    let pb = parse_semver(b);
    match (pa.major, pa.minor, pa.patch).cmp(&(pb.major, pb.minor, pb.patch)) {
        Ordering::Equal => {}
        ord => return ord,
    }

    match (pa.pre.is_empty(), pb.pre.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater, // 正式版 > 预发布版
        (false, true) => Ordering::Less,
        (false, false) => {
            for (ia, ib) in pa.pre.iter().zip(pb.pre.iter()) {
                let ord = match (ia.parse::<u64>(), ib.parse::<u64>()) {
                    (Ok(na), Ok(nb)) => na.cmp(&nb),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => ia.cmp(ib),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            pa.pre.len().cmp(&pb.pre.len())
        }
    }
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    compare_semver(current, candidate) == Ordering::Less
}

pub(crate) fn check_readonly_exe_path(exe_path: &str, os: &str) -> Option<String> {
    if os == "macos"
        && (exe_path.starts_with("/Volumes/") || exe_path.contains("/AppTranslocation/"))
    {
        return Some(
            "当前应用位于磁盘映像（DMG）或系统只读隔离目录中，无法在应用内直接覆盖安装。请将 Motely.app 拖入「应用程序」文件夹后重启，或直接下载新版安装包。"
                .into(),
        );
    }
    None
}

fn detect_readonly_bundle_warning() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let lossy = exe.to_string_lossy();
    check_readonly_exe_path(&lossy, std::env::consts::OS)
}

pub(crate) fn resolve_candidate_endpoints(
    settings: &UpdateSettings,
    server_url: Option<&str>,
) -> Result<Vec<(String, &'static str)>, String> {
    let source = normalize_update_source(Some(&settings.source));
    let clean_server = server_url
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty());

    match source.as_str() {
        "server" => {
            let srv = clean_server
                .ok_or_else(|| "当前更新源设为「当前服务器」，但尚未配置服务器地址".to_string())?;
            Ok(vec![(format!("{srv}/api/updates/latest.json"), "server")])
        }
        "github" => Ok(vec![(DEFAULT_GITHUB_UPDATER_ENDPOINT.to_string(), "github")]),
        "custom" => {
            let raw = settings
                .custom_url
                .as_deref()
                .ok_or_else(|| "当前更新源设为「自定义」，但未填写清单 URL".to_string())?;
            let normalized = normalize_update_url(raw)?;
            Ok(vec![(normalized, "custom")])
        }
        _ => {
            let mut list = Vec::new();
            if let Some(srv) = clean_server {
                list.push((format!("{srv}/api/updates/latest.json"), "server"));
            }
            list.push((DEFAULT_GITHUB_UPDATER_ENDPOINT.to_string(), "github"));
            Ok(list)
        }
    }
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

pub(crate) fn pick_release_asset_url(
    assets: &[(String, String)],
    os: &str,
    arch: &str,
) -> Option<String> {
    let mut best: Option<(i32, &str)> = None;
    for (name, url) in assets {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".sha256") || lower.ends_with(".sig") || lower.ends_with(".json") {
            continue;
        }
        let score = match os {
            "macos" => {
                if !lower.ends_with(".dmg") && !lower.ends_with(".app.tar.gz") {
                    continue;
                }
                let arch_hit = match arch {
                    "aarch64" => lower.contains("arm64") || lower.contains("aarch64"),
                    "x86_64" => lower.contains("x64") || lower.contains("x86_64") || lower.contains("amd64"),
                    _ => false,
                };
                let wrong_arch = match arch {
                    "aarch64" => lower.contains("x64") || lower.contains("x86_64") || lower.contains("amd64"),
                    "x86_64" => lower.contains("arm64") || lower.contains("aarch64"),
                    _ => false,
                };
                if wrong_arch {
                    continue;
                }
                let mut s = if lower.ends_with(".dmg") { 20 } else { 10 };
                if arch_hit {
                    s += 50;
                }
                if lower.contains("universal") {
                    s += 30;
                }
                s
            }
            "windows" => {
                if !lower.ends_with(".exe") && !lower.ends_with(".msi") {
                    continue;
                }
                let mut s = if lower.ends_with(".exe") { 30 } else { 20 };
                if arch == "x86_64" && (lower.contains("x64") || lower.contains("x86_64")) {
                    s += 40;
                } else if arch == "aarch64" && (lower.contains("arm64") || lower.contains("aarch64")) {
                    s += 40;
                }
                s
            }
            "linux" => {
                if lower.ends_with(".appimage") {
                    40
                } else if lower.ends_with(".deb") {
                    30
                } else if lower.ends_with(".rpm") {
                    20
                } else {
                    continue;
                }
            }
            _ => continue,
        };
        if best.map(|(b, _)| score > b).unwrap_or(true) {
            best = Some((score, url.as_str()));
        }
    }
    best.map(|(_, u)| u.to_string())
}

fn dispatch_update_progress(app: &AppHandle, payload: &UpdateProgressPayload) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(json) = serde_json::to_string(payload) {
            let js = format!("window.dispatchEvent(new CustomEvent('motely:update-progress', {{ detail: {json} }}))");
            let _ = win.eval(&js);
        }
    }
}

#[tauri::command]
pub fn get_update_settings(app: AppHandle) -> UpdateSettings {
    let cfg = load_client_config(&app);
    UpdateSettings {
        auto_check: cfg.auto_check_updates.unwrap_or(true),
        source: normalize_update_source(cfg.update_source.as_deref()),
        custom_url: cfg
            .custom_update_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        skipped_version: cfg
            .skipped_version
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    }
}

#[tauri::command]
pub fn set_update_settings(
    app: AppHandle,
    patch: UpdateSettingsPatch,
) -> Result<UpdateSettings, String> {
    let mut cfg = load_client_config(&app);
    if let Some(auto_check) = patch.auto_check {
        cfg.auto_check_updates = Some(auto_check);
    }
    if let Some(source) = patch.source {
        cfg.update_source = Some(normalize_update_source(Some(&source)));
    }
    if let Some(custom_url) = patch.custom_url {
        let trimmed = custom_url.trim();
        if trimmed.is_empty() {
            cfg.custom_update_url = None;
        } else {
            cfg.custom_update_url = Some(normalize_update_url(trimmed)?);
        }
    }
    if patch.clear_skipped.unwrap_or(false) {
        cfg.skipped_version = None;
    } else if let Some(skipped) = patch.skipped_version {
        let trimmed = skipped.trim().trim_start_matches(['v', 'V']);
        cfg.skipped_version = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    save_client_config(&app, &cfg)?;
    Ok(get_update_settings(app))
}

async fn fallback_check_github_release(
    http: &reqwest::Client,
    current_version: &str,
    skipped_version: Option<&str>,
) -> Result<UpdateCheckResult, String> {
    let resp = http
        .get(DEFAULT_GITHUB_RELEASE_API)
        .header("User-Agent", format!("Motely-Client/{current_version}"))
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("检查 GitHub 更新失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub Releases 返回状态 {}", resp.status()));
    }
    let rel: GitHubRelease = resp
        .json()
        .await
        .map_err(|e| format!("解析 GitHub 发布信息失败: {e}"))?;
    let raw_tag = rel.tag_name.as_deref().unwrap_or("").trim();
    let latest = raw_tag.trim_start_matches(['v', 'V']).to_string();
    if latest.is_empty() {
        return Err("GitHub 发布信息缺少版本号".into());
    }

    let has_update = is_newer_version(current_version, &latest);
    let assets: Vec<(String, String)> = rel
        .assets
        .into_iter()
        .map(|a| (a.name, a.browser_download_url))
        .collect();
    let release_url = rel
        .html_url
        .unwrap_or_else(|| DEFAULT_GITHUB_RELEASES_PAGE.to_string());
    let download_url = if has_update {
        Some(
            pick_release_asset_url(&assets, std::env::consts::OS, std::env::consts::ARCH)
                .unwrap_or_else(|| release_url.clone()),
        )
    } else {
        None
    };

    Ok(UpdateCheckResult {
        has_update,
        current_version: current_version.to_string(),
        latest_version: Some(latest.clone()),
        mode: if has_update {
            "manual".to_string()
        } else {
            "none".to_string()
        },
        notes: rel.body,
        pub_date: rel.published_at,
        download_url,
        release_url: Some(release_url),
        source_used: Some("github".to_string()),
        skipped: skipped_version == Some(latest.as_str()),
        warning: if has_update {
            Some("该版本暂未发布自动更新签名清单，请下载新版安装包手动覆盖安装。".into())
        } else {
            None
        },
    })
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    manual: bool,
) -> Result<UpdateCheckResult, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let settings = get_update_settings(app.clone());
    let server_url = state.server_url.read().ok().and_then(|g| g.clone());
    let endpoints = resolve_candidate_endpoints(&settings, server_url.as_deref())?;

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_updater::UpdaterExt;

        let mut last_err: Option<String> = None;
        for (endpoint_str, source_tag) in &endpoints {
            let parsed = match url::Url::parse(endpoint_str) {
                Ok(u) => u,
                Err(e) => {
                    last_err = Some(format!("更新地址无效: {e}"));
                    continue;
                }
            };
            let timeout = Duration::from_secs(if *source_tag == "server" { 5 } else { 12 });
            let builder = match app.updater_builder().endpoints(vec![parsed]) {
                Ok(b) => b.timeout(timeout),
                Err(e) => {
                    last_err = Some(format!("构建更新器失败: {e}"));
                    continue;
                }
            };
            let updater = match builder.build() {
                Ok(u) => u,
                Err(e) => {
                    last_err = Some(format!("初始化更新器失败: {e}"));
                    continue;
                }
            };

            match updater.check().await {
                Ok(Some(update)) => {
                    let latest = update.version.trim_start_matches(['v', 'V']).to_string();
                    let notes = update.body.clone();
                    let pub_date = update
                        .raw_json
                        .get("pub_date")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    let dl_url = update.download_url.to_string();
                    let skipped = settings.skipped_version.as_deref() == Some(latest.as_str());
                    let warning = detect_readonly_bundle_warning();
                    let mode = if warning.is_some() {
                        *state.pending_update.lock().await = None;
                        "manual".to_string()
                    } else {
                        *state.pending_update.lock().await = Some(update);
                        "auto".to_string()
                    };

                    return Ok(UpdateCheckResult {
                        has_update: true,
                        current_version,
                        latest_version: Some(latest),
                        mode,
                        notes,
                        pub_date,
                        download_url: Some(dl_url),
                        release_url: Some(DEFAULT_GITHUB_RELEASES_PAGE.to_string()),
                        source_used: Some((*source_tag).to_string()),
                        skipped,
                        warning,
                    });
                }
                Ok(None) => {
                    *state.pending_update.lock().await = None;
                    return Ok(UpdateCheckResult {
                        has_update: false,
                        current_version,
                        latest_version: None,
                        mode: "none".to_string(),
                        notes: None,
                        pub_date: None,
                        download_url: None,
                        release_url: Some(DEFAULT_GITHUB_RELEASES_PAGE.to_string()),
                        source_used: Some((*source_tag).to_string()),
                        skipped: false,
                        warning: None,
                    });
                }
                Err(e) => {
                    last_err = Some(e.to_string());
                }
            }
        }

        if settings.source != "server" && settings.source != "custom" {
            if let Ok(res) = fallback_check_github_release(
                &state.http,
                &current_version,
                settings.skipped_version.as_deref(),
            )
            .await
            {
                return Ok(res);
            }
        }

        if !manual {
            return Ok(UpdateCheckResult {
                has_update: false,
                current_version,
                latest_version: None,
                mode: "none".to_string(),
                notes: None,
                pub_date: None,
                download_url: None,
                release_url: Some(DEFAULT_GITHUB_RELEASES_PAGE.to_string()),
                source_used: None,
                skipped: false,
                warning: None,
            });
        }
        return Err(format!(
            "检查更新失败：{}",
            last_err.unwrap_or_else(|| "无法连接到更新源".into())
        ));
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = endpoints;
        let res = fallback_check_github_release(
            &state.http,
            &current_version,
            settings.skipped_version.as_deref(),
        )
        .await;
        match res {
            Ok(r) => Ok(r),
            Err(e) if !manual => {
                let _ = e;
                Ok(UpdateCheckResult {
                    has_update: false,
                    current_version,
                    latest_version: None,
                    mode: "none".to_string(),
                    notes: None,
                    pub_date: None,
                    download_url: None,
                    release_url: Some(DEFAULT_GITHUB_RELEASES_PAGE.to_string()),
                    source_used: None,
                    skipped: false,
                    warning: None,
                })
            }
            Err(e) => Err(e),
        }
    }
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _guard = UpdatingGuard::try_acquire(state.updating.clone())?;
        let update = state
            .pending_update
            .lock()
            .await
            .take()
            .ok_or_else(|| "当前没有待安装的更新，请重新检查更新".to_string())?;

        if let Some(warn) = detect_readonly_bundle_warning() {
            return Err(warn);
        }

        let mut downloaded_total: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_millis(200);
        let app_for_chunk = app.clone();
        let app_for_finish = app.clone();

        // Windows 下 install_inner 会退出旧进程，提前置 quitting 避免被关闭确认弹窗拦截
        let quitting_for_win = state.quitting.clone();
        let update = update.restart_after_install(true);

        let result = update
            .download_and_install(
                move |chunk_len, content_length| {
                    downloaded_total += chunk_len as u64;
                    let now = Instant::now();
                    let finished = content_length
                        .map(|tot| downloaded_total >= tot)
                        .unwrap_or(false);
                    if finished || now.duration_since(last_emit) >= Duration::from_millis(120) {
                        last_emit = now;
                        let percent = content_length.and_then(|tot| {
                            if tot == 0 {
                                None
                            } else {
                                Some(((downloaded_total.saturating_mul(100)) / tot).min(100) as u8)
                            }
                        });
                        dispatch_update_progress(
                            &app_for_chunk,
                            &UpdateProgressPayload {
                                stage: "downloading",
                                downloaded: downloaded_total,
                                total: content_length,
                                percent,
                            },
                        );
                    }
                },
                move || {
                    quitting_for_win.store(true, AtomicOrdering::SeqCst);
                    dispatch_update_progress(
                        &app_for_finish,
                        &UpdateProgressPayload {
                            stage: "installing",
                            downloaded: downloaded_total,
                            total: Some(downloaded_total),
                            percent: Some(100),
                        },
                    );
                },
            )
            .await;

        if let Err(e) = result {
            state.quitting.store(false, AtomicOrdering::SeqCst);
            return Err(format!("下载或安装更新失败: {e}"));
        }

        state.quitting.store(true, AtomicOrdering::SeqCst);
        dispatch_update_progress(
            &app,
            &UpdateProgressPayload {
                stage: "restarting",
                downloaded: downloaded_total,
                total: Some(downloaded_total),
                percent: Some(100),
            },
        );

        let app_restart = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            app_restart.restart();
        });
        Ok(())
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, state);
        Err("移动端不支持应用内静默覆盖升级，请下载新版安装包更新".into())
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("无效链接: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持打开 http 或 https 外部链接".into());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(parsed.as_str())
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", parsed.as_str()])
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        std::process::Command::new("xdg-open")
            .arg(parsed.as_str())
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {e}"))?;
        return Ok(());
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = parsed;
        Err("当前平台请使用系统浏览器打开链接".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefix_and_prerelease() {
        assert_eq!(compare_semver("0.2.0", "0.2.0"), Ordering::Equal);
        assert_eq!(compare_semver("v0.2.0", "0.2.1"), Ordering::Less);
        assert!(is_newer_version("0.2.0", "0.2.1"));
        assert!(is_newer_version("0.2.9", "0.10.0"));
        assert!(!is_newer_version("0.2.1", "0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.2.0"));
        assert!(is_newer_version("0.2.1-beta.1", "0.2.1"));
        assert!(is_newer_version("0.2.1-alpha.2", "0.2.1-beta.1"));
        assert!(!is_newer_version("0.2.1", "0.2.1-rc.1"));
    }

    #[test]
    fn normalize_source_and_candidate_endpoints_work() {
        assert_eq!(normalize_update_source(None), "auto");
        assert_eq!(normalize_update_source(Some("server")), "server");
        assert_eq!(normalize_update_source(Some("github")), "github");
        assert_eq!(normalize_update_source(Some("custom")), "custom");
        assert_eq!(normalize_update_source(Some("weird")), "auto");

        assert!(normalize_update_url("ftp://example.com/latest.json").is_err());
        assert!(normalize_update_url("https://notes.example.com/api/updates/latest.json").is_ok());

        let auto_with_server = resolve_candidate_endpoints(
            &UpdateSettings {
                auto_check: true,
                source: "auto".into(),
                custom_url: None,
                skipped_version: None,
            },
            Some("https://notes.example.com/"),
        )
        .unwrap();
        assert_eq!(
            auto_with_server,
            vec![
                (
                    "https://notes.example.com/api/updates/latest.json".to_string(),
                    "server"
                ),
                (DEFAULT_GITHUB_UPDATER_ENDPOINT.to_string(), "github"),
            ]
        );

        let auto_no_server = resolve_candidate_endpoints(
            &UpdateSettings {
                auto_check: true,
                source: "auto".into(),
                custom_url: None,
                skipped_version: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(
            auto_no_server,
            vec![(DEFAULT_GITHUB_UPDATER_ENDPOINT.to_string(), "github")]
        );

        assert!(resolve_candidate_endpoints(
            &UpdateSettings {
                auto_check: true,
                source: "server".into(),
                custom_url: None,
                skipped_version: None,
            },
            None,
        )
        .is_err());
    }

    #[test]
    fn pick_release_asset_matches_os_and_arch() {
        let assets = vec![
            (
                "motely-client-0.2.1-macos-x64.dmg".into(),
                "https://dl/mac-x64.dmg".into(),
            ),
            (
                "motely-client-0.2.1-macos-arm64.dmg".into(),
                "https://dl/mac-arm64.dmg".into(),
            ),
            (
                "motely-client-0.2.1-macos-arm64.app.tar.gz.sig".into(),
                "https://dl/mac-arm64.sig".into(),
            ),
            (
                "Motely_0.2.1_x64-setup.exe".into(),
                "https://dl/win-x64.exe".into(),
            ),
            (
                "Motely_0.2.1_amd64.AppImage".into(),
                "https://dl/linux.AppImage".into(),
            ),
        ];

        assert_eq!(
            pick_release_asset_url(&assets, "macos", "aarch64").as_deref(),
            Some("https://dl/mac-arm64.dmg")
        );
        assert_eq!(
            pick_release_asset_url(&assets, "macos", "x86_64").as_deref(),
            Some("https://dl/mac-x64.dmg")
        );
        assert_eq!(
            pick_release_asset_url(&assets, "windows", "x86_64").as_deref(),
            Some("https://dl/win-x64.exe")
        );
        assert_eq!(
            pick_release_asset_url(&assets, "linux", "x86_64").as_deref(),
            Some("https://dl/linux.AppImage")
        );
    }

    #[test]
    fn readonly_bundle_detection_flags_dmg_and_translocation() {
        assert!(
            check_readonly_exe_path("/Volumes/Motely/Motely.app/Contents/MacOS/motely", "macos")
                .is_some()
        );
        assert!(check_readonly_exe_path(
            "/private/var/folders/xx/AppTranslocation/ABC/d/Motely.app/Contents/MacOS/motely",
            "macos"
        )
        .is_some());
        assert!(
            check_readonly_exe_path("/Applications/Motely.app/Contents/MacOS/motely", "macos")
                .is_none()
        );
    }
}
