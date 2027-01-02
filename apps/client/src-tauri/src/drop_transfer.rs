use std::fs::{self, File};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::sync::broadcast;

use crate::net::{
    apply_native_headers, maybe_update_session_from_response, require_server_url, validate_api_path,
};
use crate::ClientState;

const CHUNK_SIZE: usize = 2 * 1024 * 1024;
const RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const MAX_RETRIES: usize = 4;
const REQUEST_TIMEOUT_SECS: u64 = 60;

/// 上传被用户主动取消时返回给前端的错误前缀（前端据此静默处理，不再弹错误提示）
pub const UPLOAD_CANCELLED_PREFIX: &str = "__MOTELY_UPLOAD_CANCELLED__";

#[derive(Debug, Clone, Serialize)]
pub struct TransferProgressPayload {
    pub transfer_id: String,
    pub direction: &'static str, // "upload" | "download"
    pub file_name: String,
    pub done_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub stage: &'static str, // "hashing" | "transferring" | "retrying" | "verifying" | "done" | "cancelled"
    /// 附加提示（如重试原因），前端可直接展示
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadedDropResult {
    pub path: String,
    pub file_name: String,
    pub item: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct UploadInitResponse {
    instant: Option<bool>,
    upload_id: String,
    chunk_size: usize,
    total_chunks: u32,
    #[serde(default)]
    uploaded_chunks: Vec<u32>,
}

fn dispatch_transfer_progress(app: &AppHandle, payload: &TransferProgressPayload) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(json) = serde_json::to_string(payload) {
            let js = format!(
                "window.dispatchEvent(new CustomEvent('motely:transfer-progress', {{ detail: {json} }}))"
            );
            let _ = win.eval(&js);
        }
    }
}

/// 该传输是否已被用户取消
pub(crate) fn is_cancelled(state: &ClientState, transfer_id: &str) -> bool {
    state
        .upload_cancels
        .read()
        .map(|g| g.contains(transfer_id))
        .unwrap_or(false)
}

/// 取消错误统一带上前缀，前端据此静默处理（不弹错误提示）
pub(crate) fn cancelled_error(file_name: &str) -> String {
    format!("{UPLOAD_CANCELLED_PREFIX}已取消上传「{file_name}」")
}

/// 等待指定传输被取消；返回即表示应当中断当前操作
async fn wait_for_cancel(
    state: &ClientState,
    transfer_id: &str,
    rx: &mut broadcast::Receiver<String>,
) {
    loop {
        if is_cancelled(state, transfer_id) {
            return;
        }
        match rx.recv().await {
            Ok(id) if id == transfer_id => return,
            Ok(_) => continue,
            Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => {
                // 广播通道已关闭：退化为轮询标记
                while !is_cancelled(state, transfer_id) {
                    let _ = tauri::async_runtime::spawn_blocking(|| {
                        std::thread::sleep(Duration::from_millis(100))
                    })
                    .await;
                }
                return;
            }
        }
    }
}

/// 取消后通知服务端清理分片上传会话（尽力而为，失败不影响本地取消结果）
async fn abort_upload_session(state: &ClientState, server_url: &str, upload_id: &str) {
    if upload_id.is_empty() {
        return;
    }
    let url = format!("{server_url}/api/uploads/{upload_id}");
    let _ = apply_native_headers(state.http.delete(&url), state)
        .timeout(Duration::from_secs(5))
        .send()
        .await;
}

/// 取消进行中的上传（前端点击"取消上传"时调用）
#[tauri::command]
pub fn native_cancel_upload(
    state: tauri::State<'_, ClientState>,
    transfer_id: String,
) -> Result<bool, String> {
    Ok(request_cancel(&state, &transfer_id))
}

/// 标记传输为已取消并广播唤醒等待中的上传任务
pub(crate) fn request_cancel(state: &ClientState, transfer_id: &str) -> bool {
    let id = transfer_id.trim().to_string();
    if id.is_empty() {
        return false;
    }
    if let Ok(mut guard) = state.upload_cancels.write() {
        guard.insert(id.clone());
        // 清理历史标记，避免集合无限增长
        if guard.len() > 64 {
            guard.clear();
            guard.insert(id.clone());
        }
    }
    let _ = state.upload_cancel_tx.send(id);
    true
}

/// 传输结束（含取消/失败）后清理取消标记，避免污染同 ID 的下一次上传
struct CancelCleanup<'a> {
    state: &'a ClientState,
    transfer_id: String,
}

impl<'a> CancelCleanup<'a> {
    fn new(state: &'a ClientState, transfer_id: &str) -> Self {
        if let Ok(mut guard) = state.upload_cancels.write() {
            guard.remove(transfer_id);
        }
        Self {
            state,
            transfer_id: transfer_id.to_string(),
        }
    }
}

impl Drop for CancelCleanup<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.upload_cancels.write() {
            guard.remove(&self.transfer_id);
        }
    }
}

pub(crate) fn sanitize_local_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file.bin");
    let cleaned: String = base
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '\0' | '"' | '\r' | '\n'))
        .collect();
    if cleaned.trim().is_empty() {
        "file.bin".to_string()
    } else {
        cleaned
    }
}

pub(crate) fn compute_file_sha256_and_size(path: &Path) -> Result<(u64, String), String> {
    let file = File::open(path).map_err(|e| format!("打开本地文件失败: {e}"))?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("读取本地文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((total, hex::encode(hasher.finalize())))
}

pub(crate) fn compute_range_bounds(total_size: u64, offset: u64, chunk_len: u64) -> (u64, u64) {
    let end = (offset + chunk_len - 1).min(total_size - 1);
    (offset, end)
}

async fn upload_file_to_drop_core(
    app: &AppHandle,
    state: &ClientState,
    file_path: &Path,
    note: &str,
    pinned: bool,
    ttl_secs: Option<i64>,
    transfer_id: &str,
) -> Result<serde_json::Value, String> {
    let server_url = require_server_url(state)?;
    let meta = fs::metadata(file_path).map_err(|e| format!("读取文件信息失败: {e}"))?;
    if !meta.is_file() {
        return Err("仅支持上传普通文件，暂不支持直接上传文件夹".into());
    }
    let file_name = sanitize_local_filename(&file_path.to_string_lossy());
    if meta.len() == 0 {
        return Err(format!("文件「{file_name}」为空文件，无法上传"));
    }

    let mut cancel_rx = state.upload_cancel_tx.subscribe();
    let _cancel_cleanup = CancelCleanup::new(state, transfer_id);

    dispatch_transfer_progress(
        app,
        &TransferProgressPayload {
            transfer_id: transfer_id.to_string(),
            direction: "upload",
            file_name: file_name.clone(),
            done_bytes: 0,
            total_bytes: meta.len(),
            percent: 0,
            stage: "hashing",
            note: None,
        },
    );

    let path_for_hash = file_path.to_path_buf();
    let (total_size, full_sha) =
        tauri::async_runtime::spawn_blocking(move || compute_file_sha256_and_size(&path_for_hash))
            .await
            .map_err(|e| format!("计算文件校验和失败: {e}"))??;

    // 1. 初始化分片上传会话
    let init_url = format!("{server_url}/api/uploads/init");
    let init_body = serde_json::json!({
        "target": "drop",
        "orig_name": file_name,
        "total_size": total_size,
        "sha256": full_sha,
        "chunk_size": CHUNK_SIZE,
        "note": note,
        "source_device": state.device_name,
        "pinned": pinned,
        "ttl_secs": ttl_secs,
    });
    let init_res = tokio::select! {
        biased;
        res = apply_native_headers(state.http.post(&init_url).json(&init_body), state)
            .timeout(Duration::from_secs(30))
            .send() => res,
        _ = wait_for_cancel(state, transfer_id, &mut cancel_rx) => {
            return Err(cancelled_error(&file_name));
        }
    }
    .map_err(|e| format!("初始化上传失败: {e}"))?;
    let init_status = init_res.status().as_u16();
    let init_text = init_res
        .text()
        .await
        .map_err(|e| format!("读取初始化响应失败: {e}"))?;
    if !(200..300).contains(&init_status) {
        maybe_update_session_from_response(
            state,
            &server_url,
            "/api/uploads/init",
            init_status,
            &init_text,
            None,
        );
        return Err(format!("__MOTELY_HTTP__:{init_status}:{init_text}"));
    }
    let init_parsed: UploadInitResponse =
        serde_json::from_str(&init_text).map_err(|e| format!("解析上传会话失败: {e}"))?;
    if init_parsed.instant.unwrap_or(false) {
        return Err("服务端返回了意外的秒传状态".into());
    }

    let upload_id = init_parsed.upload_id;
    let chunk_size = init_parsed.chunk_size;
    let total_chunks = init_parsed.total_chunks;
    let uploaded_set: std::collections::HashSet<u32> =
        init_parsed.uploaded_chunks.into_iter().collect();

    let mut done_bytes: u64 = uploaded_set
        .iter()
        .map(|&idx| {
            let start = idx as u64 * chunk_size as u64;
            let end = ((idx as u64 + 1) * chunk_size as u64).min(total_size);
            end.saturating_sub(start)
        })
        .sum();
    let mut last_emit = Instant::now() - Duration::from_millis(200);

    // 2. 逐片读取并携带 X-Chunk-SHA256 上传（失败自动指数退避重试）
    for idx in 0..total_chunks {
        if uploaded_set.contains(&idx) {
            continue;
        }
        if is_cancelled(state, transfer_id) {
            abort_upload_session(state, &server_url, &upload_id).await;
            dispatch_transfer_progress(
                app,
                &TransferProgressPayload {
                    transfer_id: transfer_id.to_string(),
                    direction: "upload",
                    file_name: file_name.clone(),
                    done_bytes,
                    total_bytes: total_size,
                    percent: ((done_bytes.saturating_mul(100)) / total_size).min(99) as u8,
                    stage: "cancelled",
                    note: None,
                },
            );
            return Err(cancelled_error(&file_name));
        }
        let offset = idx as u64 * chunk_size as u64;
        let len = ((offset + chunk_size as u64).min(total_size) - offset) as usize;
        let p_clone = file_path.to_path_buf();
        let (chunk_bytes, chunk_sha) = tauri::async_runtime::spawn_blocking(move || {
            let mut f = File::open(&p_clone).map_err(|e| format!("读取本地文件分片失败: {e}"))?;
            f.seek(SeekFrom::Start(offset))
                .map_err(|e| format!("定位文件分片失败: {e}"))?;
            let mut buf = vec![0u8; len];
            f.read_exact(&mut buf)
                .map_err(|e| format!("读取文件分片字节失败: {e}"))?;
            let sha = hex::encode(Sha256::digest(&buf));
            Ok::<_, String>((buf, sha))
        })
        .await
        .map_err(|e| format!("分片读取任务异常: {e}"))??;

        let chunk_url = format!("{server_url}/api/uploads/{upload_id}/chunks/{idx}");
        let mut last_err = String::new();
        let mut ok = false;
        for attempt in 0..MAX_RETRIES {
            if attempt > 0 {
                let backoff_ms = 400u64 * (1u64 << (attempt - 1));
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    std::thread::sleep(Duration::from_millis(backoff_ms))
                })
                .await;
            }
            let builder = apply_native_headers(
                state
                    .http
                    .put(&chunk_url)
                    .header("X-Chunk-SHA256", &chunk_sha)
                    .header("Content-Type", "application/octet-stream")
                    .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
                    .body(chunk_bytes.clone()),
                state,
            );
            // 取消优先：一旦用户点击取消，立即中断在途请求，不再空等到超时
            let send_result = tokio::select! {
                biased;
                res = builder.send() => Some(res),
                _ = wait_for_cancel(state, transfer_id, &mut cancel_rx) => None,
            };
            let Some(send_result) = send_result else {
                abort_upload_session(state, &server_url, &upload_id).await;
                dispatch_transfer_progress(
                    app,
                    &TransferProgressPayload {
                        transfer_id: transfer_id.to_string(),
                        direction: "upload",
                        file_name: file_name.clone(),
                        done_bytes,
                        total_bytes: total_size,
                        percent: ((done_bytes.saturating_mul(100)) / total_size).min(99) as u8,
                        stage: "cancelled",
                        note: None,
                    },
                );
                return Err(cancelled_error(&file_name));
            };
            match send_result {
                Ok(res) => {
                    let st = res.status().as_u16();
                    let body = res.text().await.unwrap_or_default();
                    if (200..300).contains(&st) {
                        ok = true;
                        break;
                    }
                    last_err = format!("HTTP {st}: {body}");
                    if st == 401 || st == 403 || st == 404 {
                        break;
                    }
                }
                Err(e) => {
                    last_err = format!("分片 #{idx} 上传请求失败: {e}");
                }
            }
            // 重试提示：让界面明确告知"正在重试"，避免看起来像卡死
            if attempt + 1 < MAX_RETRIES {
                dispatch_transfer_progress(
                    app,
                    &TransferProgressPayload {
                        transfer_id: transfer_id.to_string(),
                        direction: "upload",
                        file_name: file_name.clone(),
                        done_bytes,
                        total_bytes: total_size,
                        percent: ((done_bytes.saturating_mul(100)) / total_size).min(99) as u8,
                        stage: "retrying",
                        note: Some(format!(
                            "第 {} 片上传失败（{last_err}），正在重试（{}/{}）",
                            idx + 1,
                            attempt + 2,
                            MAX_RETRIES
                        )),
                    },
                );
            }
        }
        if !ok {
            return Err(format!("文件「{file_name}」第 {} 分片上传失败（{last_err}）", idx + 1));
        }

        done_bytes = (done_bytes + len as u64).min(total_size);
        let now = Instant::now();
        if done_bytes >= total_size || now.duration_since(last_emit) >= Duration::from_millis(120) {
            last_emit = now;
            let pct = ((done_bytes.saturating_mul(100)) / total_size).min(99) as u8;
            dispatch_transfer_progress(
                app,
                &TransferProgressPayload {
                    transfer_id: transfer_id.to_string(),
                    direction: "upload",
                    file_name: file_name.clone(),
                    done_bytes,
                    total_bytes: total_size,
                    percent: pct,
                    stage: "transferring",
                    note: None,
                },
            );
        }
    }

    // 3. 通知服务端校验整文件 SHA-256 并加密落盘
    dispatch_transfer_progress(
        app,
        &TransferProgressPayload {
            transfer_id: transfer_id.to_string(),
            direction: "upload",
            file_name: file_name.clone(),
            done_bytes: total_size,
            total_bytes: total_size,
            percent: 99,
            stage: "verifying",
            note: None,
        },
    );

    let comp_url = format!("{server_url}/api/uploads/{upload_id}/complete");
    let comp_res = tokio::select! {
        biased;
        res = apply_native_headers(state.http.post(&comp_url), state)
            .timeout(Duration::from_secs(120))
            .send() => res,
        _ = wait_for_cancel(state, transfer_id, &mut cancel_rx) => {
            abort_upload_session(state, &server_url, &upload_id).await;
            dispatch_transfer_progress(
                app,
                &TransferProgressPayload {
                    transfer_id: transfer_id.to_string(),
                    direction: "upload",
                    file_name: file_name.clone(),
                    done_bytes: total_size,
                    total_bytes: total_size,
                    percent: 99,
                    stage: "cancelled",
                    note: None,
                },
            );
            return Err(cancelled_error(&file_name));
        }
    }
    .map_err(|e| format!("合并校验文件失败: {e}"))?;
    let comp_status = comp_res.status().as_u16();
    let comp_text = comp_res
        .text()
        .await
        .map_err(|e| format!("读取合并响应失败: {e}"))?;
    if !(200..300).contains(&comp_status) {
        return Err(format!("服务端校验失败 HTTP {comp_status}: {comp_text}"));
    }

    let parsed: serde_json::Value =
        serde_json::from_str(&comp_text).map_err(|e| format!("解析上传结果失败: {e}"))?;
    dispatch_transfer_progress(
        app,
        &TransferProgressPayload {
            transfer_id: transfer_id.to_string(),
            direction: "upload",
            file_name,
            done_bytes: total_size,
            total_bytes: total_size,
            percent: 100,
            stage: "done",
            note: None,
        },
    );

    Ok(parsed
        .get("drop_file")
        .cloned()
        .unwrap_or(parsed))
}

async fn download_verified_to_path(
    app: &AppHandle,
    state: &ClientState,
    api_path: &str,
    dest_path: &Path,
    file_name: &str,
    expected_sha256: &str,
    expected_size: u64,
    transfer_id: &str,
) -> Result<(), String> {
    let server_url = require_server_url(state)?;
    let path = validate_api_path(api_path)?;
    let full_url = format!("{server_url}{path}");
    let clean_expected_sha = expected_sha256.trim().to_ascii_lowercase();

    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建保存目录失败: {e}"))?;
    }

    let part_path = dest_path.with_extension(format!("motely_part_{}", std::process::id()));
    let _ = fs::remove_file(&part_path);

    let mut out_file = File::create(&part_path).map_err(|e| format!("创建临时文件失败: {e}"))?;
    let mut offset: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_millis(200);

    if expected_size > 0 {
        while offset < expected_size {
            let (start, end_incl) = compute_range_bounds(expected_size, offset, RANGE_CHUNK_BYTES);
            let want_len = (end_incl - start + 1) as usize;
            let range_val = format!("bytes={start}-{end_incl}");

            let mut last_err = String::new();
            let mut chunk_bytes: Option<Vec<u8>> = None;
            for attempt in 0..MAX_RETRIES {
                if attempt > 0 {
                    let backoff_ms = 400u64 * (1u64 << (attempt - 1));
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        std::thread::sleep(Duration::from_millis(backoff_ms));
                    })
                    .await;
                }
                let req = apply_native_headers(
                    state
                        .http
                        .get(&full_url)
                        .header("Range", &range_val)
                        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS)),
                    state,
                );
                match req.send().await {
                    Ok(res) => {
                        let st = res.status().as_u16();
                        if st == 206 || (st == 200 && start == 0) {
                            match res.bytes().await {
                                Ok(b) => {
                                    if b.len() == want_len || (st == 200 && b.len() as u64 == expected_size) {
                                        chunk_bytes = Some(b.to_vec());
                                        break;
                                    }
                                    last_err = format!(
                                        "分段大小不匹配（预期 {want_len}，实际 {}）",
                                        b.len()
                                    );
                                }
                                Err(e) => last_err = format!("读取响应流失败: {e}"),
                            }
                        } else {
                            let txt = res.text().await.unwrap_or_default();
                            last_err = format!("HTTP {st}: {txt}");
                            if st == 401 || st == 404 {
                                break;
                            }
                        }
                    }
                    Err(e) => last_err = format!("下载请求失败: {e}"),
                }
            }

            let Some(bytes) = chunk_bytes else {
                drop(out_file);
                let _ = fs::remove_file(&part_path);
                return Err(format!("下载分段失败（{last_err}）"));
            };

            out_file
                .write_all(&bytes)
                .map_err(|e| format!("写入临时文件失败: {e}"))?;
            offset += bytes.len() as u64;

            let now = Instant::now();
            if offset >= expected_size || now.duration_since(last_emit) >= Duration::from_millis(120)
            {
                last_emit = now;
                let pct = ((offset.saturating_mul(100)) / expected_size).min(99) as u8;
                dispatch_transfer_progress(
                    app,
                    &TransferProgressPayload {
                        transfer_id: transfer_id.to_string(),
                        direction: "download",
                        file_name: file_name.to_string(),
                        done_bytes: offset,
                        total_bytes: expected_size,
                        percent: pct,
                        stage: "transferring",
                        note: None,
                    },
                );
            }
        }
    }

    out_file
        .sync_all()
        .map_err(|e| format!("落盘临时文件失败: {e}"))?;
    drop(out_file);

    dispatch_transfer_progress(
        app,
        &TransferProgressPayload {
            transfer_id: transfer_id.to_string(),
            direction: "download",
            file_name: file_name.to_string(),
            done_bytes: expected_size,
            total_bytes: expected_size,
            percent: 99,
            stage: "verifying",
            note: None,
        },
    );

    let p_verify = part_path.clone();
    let (actual_size, actual_sha) =
        tauri::async_runtime::spawn_blocking(move || compute_file_sha256_and_size(&p_verify))
            .await
            .map_err(|e| format!("校验下载文件失败: {e}"))??;

    if actual_size != expected_size || actual_sha != clean_expected_sha {
        let _ = fs::remove_file(&part_path);
        return Err(format!(
            "下载完整性校验失败（预期 {expected_size}B / {clean_expected_sha}，实际 {actual_size}B / {actual_sha}），已丢弃损坏文件，请重试"
        ));
    }

    fs::rename(&part_path, dest_path).map_err(|e| {
        let _ = fs::remove_file(&part_path);
        format!("保存最终文件失败: {e}")
    })?;

    dispatch_transfer_progress(
        app,
        &TransferProgressPayload {
            transfer_id: transfer_id.to_string(),
            direction: "download",
            file_name: file_name.to_string(),
            done_bytes: expected_size,
            total_bytes: expected_size,
            percent: 100,
            stage: "done",
            note: None,
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn native_pick_and_upload_drop_files(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    note: Option<String>,
    pinned: Option<bool>,
    ttl_secs: Option<i64>,
) -> Result<Vec<UploadedDropResult>, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_dialog::DialogExt;
        let app_for_pick = app.clone();
        let picked = tauri::async_runtime::spawn_blocking(move || {
            app_for_pick.dialog().file().blocking_pick_files()
        })
        .await
        .map_err(|e| format!("打开文件选择器失败: {e}"))?;

        let Some(list) = picked else {
            return Ok(Vec::new());
        };
        let mut results = Vec::new();
        for (idx, fp) in list.into_iter().enumerate() {
            let path = fp
                .into_path()
                .map_err(|e| format!("无法解析所选文件路径: {e}"))?;
            let tid = format!("up-pick-{idx}-{}", std::process::id());
            let item = upload_file_to_drop_core(
                &app,
                &state,
                &path,
                note.as_deref().unwrap_or(""),
                pinned.unwrap_or(false),
                ttl_secs,
                &tid,
            )
            .await?;
            results.push(UploadedDropResult {
                path: path.to_string_lossy().to_string(),
                file_name: sanitize_local_filename(&path.to_string_lossy()),
                item,
            });
        }
        Ok(results)
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, state, note, pinned, ttl_secs);
        Err("移动端请直接使用网页文件选择器上传".into())
    }
}

#[tauri::command]
pub async fn native_upload_paths_to_drop(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    paths: Vec<String>,
    note: Option<String>,
    pinned: Option<bool>,
    ttl_secs: Option<i64>,
) -> Result<Vec<UploadedDropResult>, String> {
    let mut results = Vec::new();
    for (idx, raw) in paths.into_iter().enumerate() {
        let path = PathBuf::from(raw.trim());
        if !path.is_file() {
            continue;
        }
        let tid = format!("up-path-{idx}-{}", std::process::id());
        let item = upload_file_to_drop_core(
            &app,
            &state,
            &path,
            note.as_deref().unwrap_or(""),
            pinned.unwrap_or(false),
            ttl_secs,
            &tid,
        )
        .await?;
        results.push(UploadedDropResult {
            path: path.to_string_lossy().to_string(),
            file_name: sanitize_local_filename(&path.to_string_lossy()),
            item,
        });
    }
    Ok(results)
}

#[tauri::command]
pub async fn native_drop_download_and_save(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    id: String,
    orig_name: String,
    expected_sha256: String,
    expected_size: u64,
) -> Result<bool, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_dialog::DialogExt;
        let clean_name = sanitize_local_filename(&orig_name);
        let app_pick = app.clone();
        let name_pick = clean_name.clone();
        let picked = tauri::async_runtime::spawn_blocking(move || {
            app_pick
                .dialog()
                .file()
                .set_file_name(&name_pick)
                .blocking_save_file()
        })
        .await
        .map_err(|e| format!("打开保存对话框失败: {e}"))?;

        let Some(fp) = picked else {
            return Ok(false);
        };
        let dest_path = fp
            .into_path()
            .map_err(|e| format!("无法解析保存路径: {e}"))?;
        let api_path = format!("/api/drop/{id}/download");
        let tid = format!("dl-save-{id}");
        download_verified_to_path(
            &app,
            &state,
            &api_path,
            &dest_path,
            &clean_name,
            &expected_sha256,
            expected_size,
            &tid,
        )
        .await?;
        Ok(true)
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, state, id, orig_name, expected_sha256, expected_size);
        Err("移动端请使用浏览器下载保存".into())
    }
}

#[tauri::command]
pub async fn native_drop_copy_to_clipboard(
    app: AppHandle,
    state: tauri::State<'_, ClientState>,
    id: String,
    orig_name: String,
    expected_sha256: String,
    expected_size: u64,
) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let clean_name = sanitize_local_filename(&orig_name);
        let cache_base = app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("无法获取缓存目录: {e}"))?
            .join("drop_clipboard")
            .join(&id);
        let target_path = cache_base.join(&clean_name);

        let mut already_valid = false;
        if target_path.is_file() {
            let p_check = target_path.clone();
            if let Ok((sz, sha)) =
                tauri::async_runtime::spawn_blocking(move || compute_file_sha256_and_size(&p_check))
                    .await
                    .unwrap_or_else(|_| Err("check failed".into()))
            {
                if sz == expected_size && sha == expected_sha256.trim().to_ascii_lowercase() {
                    already_valid = true;
                }
            }
        }

        if !already_valid {
            let api_path = format!("/api/drop/{id}/download");
            let tid = format!("dl-cb-{id}");
            download_verified_to_path(
                &app,
                &state,
                &api_path,
                &target_path,
                &clean_name,
                &expected_sha256,
                expected_size,
                &tid,
            )
            .await?;
        }

        let p_clip = target_path.clone();
        tauri::async_runtime::spawn_blocking(move || copy_file_to_os_clipboard(&p_clip))
            .await
            .map_err(|e| format!("写入剪贴板任务失败: {e}"))??;
        Ok(())
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, state, id, orig_name, expected_sha256, expected_size);
        Err("移动端暂不支持直接写入剪贴板文件对象".into())
    }
}

#[tauri::command]
pub fn native_read_clipboard_files() -> Result<Vec<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"
ObjC.import('AppKit');
var pb = $.NSPasteboard.generalPasteboard;
var out = [];
var items = pb.pasteboardItems;
if (items) {
  var cnt = items.count;
  for (var i = 0; i < cnt; i++) {
    var s = items.objectAtIndex(i).stringForType($.NSPasteboardTypeFileURL);
    if (s) {
      var u = $.NSURL.URLWithString(s);
      if (u && u.isFileURL) {
        var p = ObjC.unwrap(u.path);
        if (p) out.push(p);
      }
    }
  }
}
JSON.stringify(out);
"#;
        let out = std::process::Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", script])
            .output()
            .map_err(|e| format!("读取系统剪贴板失败: {e}"))?;
        if !out.status.success() {
            return Ok(Vec::new());
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        let raw_list: Vec<String> = serde_json::from_str(stdout.trim()).unwrap_or_default();
        Ok(raw_list
            .into_iter()
            .filter(|p| Path::new(p).is_file())
            .collect())
    }

    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }",
            ])
            .output()
            .map_err(|e| format!("读取系统剪贴板失败: {e}"))?;
        if !out.status.success() {
            return Ok(Vec::new());
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        Ok(stdout
            .lines()
            .map(str::trim)
            .filter(|p| !p.is_empty() && Path::new(p).is_file())
            .map(str::to_string)
            .collect())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(Vec::new())
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn copy_file_to_os_clipboard(file_path: &Path) -> Result<(), String> {
    let abs = fs::canonicalize(file_path).unwrap_or_else(|_| file_path.to_path_buf());
    let abs_str = abs.to_string_lossy().to_string();

    #[cfg(target_os = "macos")]
    {
        let script = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
function run(argv) {
  var p = argv[0];
  var url = $.NSURL.fileURLWithPath(p);
  var pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  var ok = pb.writeObjects($.NSArray.arrayWithObject(url));
  return ok ? 'OK' : 'FAIL';
}
"#;
        let out = std::process::Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", script, "--", &abs_str])
            .output()
            .map_err(|e| format!("调用 macOS 剪贴板失败: {e}"))?;
        let res = String::from_utf8_lossy(&out.stdout);
        if !out.status.success() || !res.contains("OK") {
            let err = String::from_utf8_lossy(&out.stderr);
            let detail = if !err.trim().is_empty() {
                err.trim().to_string()
            } else {
                res.trim().to_string()
            };
            return Err(format!("写入系统剪贴板文件失败: {detail}"));
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                &format!("Set-Clipboard -Path '{}'", abs_str.replace('\'', "''")),
            ])
            .output()
            .map_err(|e| format!("调用 Windows 剪贴板失败: {e}"))?;
        if !out.status.success() {
            return Err("写入 Windows 剪贴板文件失败".into());
        }
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = abs_str;
        Err("当前 Linux 环境暂不支持写入文件对象到剪贴板，请使用「下载保存」".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_state() -> ClientState {
        let (tx, _rx) = broadcast::channel::<String>(16);
        ClientState {
            shortcut_registered: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            quitting: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            updating: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            pending_update: Default::default(),
            config_dir: std::sync::Arc::new(std::sync::RwLock::new(None)),
            close_behavior: std::sync::Arc::new(std::sync::RwLock::new("ask".to_string())),
            session_persistence: std::sync::Arc::new(std::sync::RwLock::new(
                "encrypted_disk".to_string(),
            )),
            server_url: std::sync::Arc::new(std::sync::RwLock::new(None)),
            session_token: std::sync::Arc::new(std::sync::RwLock::new(None)),
            http: reqwest::Client::new(),
            device_name: "test-device".to_string(),
            upload_cancels: std::sync::Arc::new(std::sync::RwLock::new(
                std::collections::HashSet::new(),
            )),
            upload_cancel_tx: tx,
        }
    }

    #[tokio::test]
    async fn cancel_marks_transfer_and_wakes_waiter() {
        let state = test_state();
        let mut rx = state.upload_cancel_tx.subscribe();
        assert!(!is_cancelled(&state, "up-1"));
        assert!(request_cancel(&state, "up-1"));
        assert!(is_cancelled(&state, "up-1"));
        // 广播应唤醒等待中的任务
        assert_eq!(rx.recv().await.unwrap(), "up-1");
    }

    #[test]
    fn cancel_ignores_blank_transfer_id() {
        let state = test_state();
        assert!(!request_cancel(&state, "   "));
        assert!(!is_cancelled(&state, ""));
    }

    #[test]
    fn cancel_cleanup_clears_marker_for_next_upload() {
        let state = test_state();
        {
            let _cleanup = CancelCleanup::new(&state, "up-pick-0-1234");
            assert!(!is_cancelled(&state, "up-pick-0-1234"));
            request_cancel(&state, "up-pick-0-1234");
            assert!(is_cancelled(&state, "up-pick-0-1234"));
        }
        // 传输结束后标记应被清理，同 ID 的下一次上传不会被误取消
        assert!(!is_cancelled(&state, "up-pick-0-1234"));
    }

    #[tokio::test]
    async fn wait_for_cancel_returns_only_for_matching_transfer() {
        let state = test_state();
        let mut rx = state.upload_cancel_tx.subscribe();
        // 其他传输的取消不应影响当前传输
        request_cancel(&state, "other");
        assert!(!is_cancelled(&state, "mine"));
        request_cancel(&state, "mine");
        wait_for_cancel(&state, "mine", &mut rx).await;
        assert!(is_cancelled(&state, "mine"));
    }

    #[test]
    fn range_bounds_and_filename_sanitize_work() {
        assert_eq!(compute_range_bounds(10_000, 0, 2048), (0, 2047));
        assert_eq!(compute_range_bounds(10_000, 9_000, 2048), (9_000, 9_999));
        assert_eq!(sanitize_local_filename("/tmp/my\"file.zip"), "myfile.zip");
        assert_eq!(sanitize_local_filename("   "), "file.bin");
    }

    #[test]
    fn compute_file_sha256_and_size_is_exact() {
        let tmp = std::env::temp_dir().join(format!("motely_drop_tf_{}.bin", std::process::id()));
        let payload = vec![0x5au8; 200_000];
        fs::write(&tmp, &payload).unwrap();
        let (sz, sha) = compute_file_sha256_and_size(&tmp).unwrap();
        assert_eq!(sz, 200_000);
        assert_eq!(sha, hex::encode(Sha256::digest(&payload)));
        let _ = fs::remove_file(&tmp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_jxa_pasteboard_writes_and_reads_file_url_on_isolated_pasteboard() {
        let tmp = std::env::temp_dir().join(format!("motely_pb_test_{}.txt", std::process::id()));
        fs::write(&tmp, b"clipboard test").unwrap();
        let abs = fs::canonicalize(&tmp).unwrap();
        let abs_str = abs.to_string_lossy().to_string();

        let script = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
function run(argv) {
  var p = argv[0];
  var url = $.NSURL.fileURLWithPath(p);
  var pb = $.NSPasteboard.pasteboardWithUniqueName;
  pb.clearContents;
  var ok = pb.writeObjects($.NSArray.arrayWithObject(url));
  var items = pb.pasteboardItems;
  var back = items && items.count > 0 ? ObjC.unwrap(items.objectAtIndex(0).stringForType($.NSPasteboardTypeFileURL)) : '';
  return JSON.stringify({ ok: !!ok, back: back });
}
"#;
        let out = std::process::Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", script, "--", &abs_str])
            .output()
            .unwrap();
        let _ = fs::remove_file(&tmp);
        assert!(
            out.status.success(),
            "osascript failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let parsed: serde_json::Value =
            serde_json::from_slice(&out.stdout).expect("valid JSON output");
        assert_eq!(parsed["ok"].as_bool(), Some(true));
        assert!(parsed["back"].as_str().unwrap_or("").starts_with("file:///"));
    }
}
