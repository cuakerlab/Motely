import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudUpload, ShieldCheck } from 'lucide-react';
import { tGlobal, useI18n } from '../i18n';
import type { TransferProgressEvent } from '../platform/bridge';
import type { GlobalUploadProgress } from '../utils/transferEngine';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v >= 10 || u === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[u]}`;
}

function titleForTarget(
  target: GlobalUploadProgress['target'],
  stage: GlobalUploadProgress['stage'],
  t: (key: 'upload.doneDrop' | 'upload.doneShare' | 'upload.doneAttachment' | 'upload.toDrop' | 'upload.toShare' | 'upload.toAttachment') => string,
): string {
  if (stage === 'done') {
    if (target === 'drop') return t('upload.doneDrop');
    if (target === 'share') return t('upload.doneShare');
    return t('upload.doneAttachment');
  }
  if (target === 'drop') return t('upload.toDrop');
  if (target === 'share') return t('upload.toShare');
  return t('upload.toAttachment');
}

/**
 * 全端统一居中上传等待与进度提示弹层：
 * - 接收 Web 传输引擎与鸿蒙原生 `motely:upload-progress` 事件；
 * - 接收 Tauri 桌面端 `motely:transfer-progress` (direction === 'upload') 事件。
 */
export function UploadProgressModal() {
  const { t } = useI18n();
  const [state, setState] = useState<GlobalUploadProgress | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearHideTimer = () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const applyProgress = (next: GlobalUploadProgress) => {
      clearHideTimer();
      if (!next.active || next.stage === 'error') {
        setState(null);
        return;
      }
      setState(next);
      if (next.stage === 'done') {
        hideTimerRef.current = window.setTimeout(() => {
          setState(null);
          hideTimerRef.current = null;
        }, 550);
      }
    };

    const onUploadProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<GlobalUploadProgress>).detail;
      if (!detail) return;
      applyProgress(detail);
    };

    const onNativeTransferProgress = (ev: Event) => {
      const d = (ev as CustomEvent<TransferProgressEvent>).detail;
      if (!d || d.direction !== 'upload') return;
      const stage =
        d.stage === 'hashing'
          ? 'hashing'
          : d.stage === 'verifying'
            ? 'saving'
            : d.stage === 'done'
              ? 'done'
              : 'uploading';
      const message =
        stage === 'hashing'
          ? tGlobal('upload.hashing')
          : stage === 'saving'
            ? tGlobal('upload.saving')
            : stage === 'done'
              ? tGlobal('upload.doneMsg')
              : tGlobal('upload.chunking');
      applyProgress({
        id: d.transfer_id,
        active: true,
        stage,
        fileName: d.file_name,
        currentIndex: 1,
        totalFiles: 1,
        sentBytes: d.done_bytes,
        totalBytes: d.total_bytes,
        percent: stage === 'done' ? 100 : Math.min(99, d.percent),
        target: 'drop',
        message,
      });
    };

    window.addEventListener('motely:upload-progress', onUploadProgress);
    window.addEventListener('motely:transfer-progress', onNativeTransferProgress);
    return () => {
      clearHideTimer();
      window.removeEventListener('motely:upload-progress', onUploadProgress);
      window.removeEventListener('motely:transfer-progress', onNativeTransferProgress);
    };
  }, []);

  if (!state) return null;

  const isIndeterminate =
    state.stage === 'preparing' ||
    state.stage === 'hashing' ||
    (state.stage === 'uploading' && state.totalBytes <= 0);
  const clampedPct = Math.max(0, Math.min(100, Math.round(state.percent)));

  return (
    <div className="upload-overlay" role="status" aria-live="polite" aria-busy={state.stage !== 'done'}>
      <div className="upload-modal">
        <div className="upload-head">
          <div className={`upload-orbit${state.stage === 'done' ? ' is-done' : ''}`}>
            {state.stage === 'done' ? (
              <CheckCircle2 size={24} />
            ) : (
              <>
                <span className="upload-ring" />
                <CloudUpload size={22} className="upload-ico" />
              </>
            )}
          </div>
          <div className="upload-head-text">
            <div className="upload-kicker">
              <ShieldCheck size={12} />
              <span>SHA-256 INTEGRITY TRANSFER</span>
              {state.totalFiles > 1 && (
                <span className="upload-batch">
                  {state.currentIndex} / {state.totalFiles}
                </span>
              )}
            </div>
            <h3>{titleForTarget(state.target, state.stage, t)}</h3>
          </div>
        </div>

        {state.fileName && (
          <div className="upload-filename" title={state.fileName}>
            {state.fileName}
          </div>
        )}

        <div className="upload-track" aria-hidden="true">
          <div
            className={`upload-bar${isIndeterminate ? ' is-indeterminate' : ''}${state.stage === 'done' ? ' is-done' : ''}`}
            style={isIndeterminate ? undefined : { width: `${clampedPct}%` }}
          />
        </div>

        <div className="upload-foot mono">
          <span className="upload-msg">{state.message || t('upload.processing')}</span>
          <span className="upload-num">
            {isIndeterminate ? (
              t('upload.preparing')
            ) : state.totalBytes > 0 ? (
              `${clampedPct}% · ${formatBytes(state.sentBytes)} / ${formatBytes(state.totalBytes)}`
            ) : (
              `${clampedPct}%`
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
