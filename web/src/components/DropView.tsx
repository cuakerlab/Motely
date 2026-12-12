import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ClipboardCopy,
  Download,
  ExternalLink,
  File as FileIcon,
  FilePlus2,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  Paperclip,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { api, type DropFile, type DropShareInfo, type DropStats } from '../api/client';
import {
  copyDropFileToClipboard,
  downloadDropFileAndSave,
  isDesktopApp,
  openExternalUrl,
  pickAndUploadDropFiles,
  readClipboardFilePaths,
  resolveAssetUrl,
  saveFile,
  type TransferProgressEvent,
  uploadPathsToDrop,
} from '../platform/bridge';
import { copyTextSafely } from '../utils/mcpPrompt';
import {
  downloadVerifiedBytes,
  isUploadCancelledError,
  uploadCancelledMessage,
  type TransferProgress,
} from '../utils/transferEngine';
import type { LightboxPayload } from './ImageLightbox';
import { useI18n } from '../i18n';

export interface DropViewProps {
  refreshSignal?: number;
  baseUrl?: string;
  familyEnabled?: boolean;
  currentUserId?: string;
  isOwner?: boolean;
  onCountChange?: (count: number) => void;
  onOpenLightbox: (item: LightboxPayload) => void;
  onSendToNote: (item: DropFile) => void;
  onToast: (msg: string) => void;
}

type KindFilter = 'all' | 'image' | 'document' | 'archive' | 'media' | 'other';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v >= 10 || u === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[u]}`;
}

function formatExpiry(
  expiresAt: number | null,
  pinned: boolean,
  t: ReturnType<typeof useI18n>['t'],
): string {
  if (pinned || expiresAt === null) return t('drop.expiryPinned');
  const diff = expiresAt - Date.now();
  if (diff <= 0) return t('drop.expirySoon');
  const hours = Math.floor(diff / 3_600_000);
  if (hours >= 24) {
    const days = Math.ceil(hours / 24);
    return t('drop.expiryDays', { n: days });
  }
  if (hours >= 1) return t('drop.expiryHours', { n: hours });
  const mins = Math.max(1, Math.ceil(diff / 60_000));
  return t('drop.expiryMins', { n: mins });
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function kindIconFor(mime: string, isImage: boolean) {
  if (isImage) return <ImageIcon size={20} />;
  if (mime.startsWith('video/') || mime.startsWith('audio/')) return <Film size={20} />;
  if (mime.includes('zip') || mime.includes('tar') || mime.includes('gzip') || mime.includes('rar') || mime.includes('7z')) {
    return <Archive size={20} />;
  }
  return <FileIcon size={20} />;
}

interface TransferItem {
  id: string;
  direction: 'upload' | 'download';
  fileName: string;
  doneBytes: number;
  totalBytes: number;
  percent: number;
  stage: 'hashing' | 'transferring' | 'retrying' | 'verifying' | 'done' | 'cancelled';
}

export function DropView({
  refreshSignal = 0,
  baseUrl,
  familyEnabled = false,
  currentUserId,
  isOwner = true,
  onCountChange,
  onOpenLightbox,
  onSendToNote,
  onToast,
}: DropViewProps) {
  const { t, formatDateTime } = useI18n();
  const isDesktop = isDesktopApp();
  const kindTabs = useMemo<Array<{ id: KindFilter; label: string }>>(
    () => [
      { id: 'all', label: t('drop.kind.all') },
      { id: 'image', label: t('drop.kind.image') },
      { id: 'document', label: t('drop.kind.document') },
      { id: 'archive', label: t('drop.kind.archive') },
      { id: 'media', label: t('drop.kind.media') },
      { id: 'other', label: t('drop.kind.other') },
    ],
    [t],
  );
  const [items, setItems] = useState<DropFile[]>([]);
  const [stats, setStats] = useState<DropStats>({ total_count: 0, pinned_count: 0, total_bytes: 0 });
  const [maxBytes, setMaxBytes] = useState<number>(500 * 1024 * 1024);
  const [loading, setLoading] = useState<boolean>(true);
  const [query, setQuery] = useState<string>('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [scope, setScope] = useState<'all' | 'mine' | 'family'>('all');
  const [uploadVisibility, setUploadVisibility] = useState<'private' | 'family'>('private');
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [transfers, setTransfers] = useState<Record<string, TransferItem>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState<string>('');

  // 临时外链分享弹窗状态（明文 share_url 仅在刚生成时返回，刷新后再打开仅显示元数据与状态）
  const [shareTarget, setShareTarget] = useState<DropFile | null>(null);
  const [shareLoading, setShareLoading] = useState<boolean>(false);
  const [shareInfo, setShareInfo] = useState<(Omit<DropShareInfo, 'share_url'> & { share_url?: string }) | null>(null);
  const [shareTtlHours, setShareTtlHours] = useState<number>(24);
  const [shareMaxDownloads, setShareMaxDownloads] = useState<string>('1');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const upsertTransfer = useCallback((item: TransferItem) => {
    setTransfers((prev) => ({ ...prev, [item.id]: item }));
    if (item.stage === 'done' || item.stage === 'cancelled') {
      window.setTimeout(() => {
        setTransfers((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }, 1400);
    }
  }, []);

  const handleEngineProgress = useCallback(
    (p: TransferProgress) => {
      upsertTransfer({
        id: p.transferId,
        direction: p.direction,
        fileName: p.fileName,
        doneBytes: p.doneBytes,
        totalBytes: p.totalBytes,
        percent: p.percent,
        stage: p.stage,
      });
    },
    [upsertTransfer],
  );

  const loadList = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await api.listDrop({
          q: query,
          kind,
          scope: familyEnabled ? scope : 'all',
        });
        setItems(res.items);
        setStats(res.stats);
        setMaxBytes(res.max_bytes);
        onCountChange?.(res.stats.total_count);
      } catch (err) {
        onToast(err instanceof Error ? err.message : t('drop.loadFailed'));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [familyEnabled, kind, onCountChange, onToast, query, scope, t],
  );

  useEffect(() => {
    void loadList();
  }, [loadList, refreshSignal]);

  // 监听桌面端原生传输进度（Rust 侧分片与 Range 下载）
  useEffect(() => {
    const onNativeProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<TransferProgressEvent>).detail;
      if (!detail?.transfer_id) return;
      upsertTransfer({
        id: detail.transfer_id,
        direction: detail.direction,
        fileName: detail.file_name,
        doneBytes: detail.done_bytes,
        totalBytes: detail.total_bytes,
        percent: detail.percent,
        stage: detail.stage,
      });
    };
    window.addEventListener('motely:transfer-progress', onNativeProgress);
    return () => window.removeEventListener('motely:transfer-progress', onNativeProgress);
  }, [upsertTransfer]);

  const uploadBrowserFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const validFiles: File[] = [];
      for (const f of files) {
        if (f.size > maxBytes) {
          onToast(t('drop.exceedsLimit', { name: f.name, limit: formatBytes(maxBytes) }));
          continue;
        }
        validFiles.push(f);
      }
      let okCount = 0;
      for (let i = 0; i < validFiles.length; i++) {
        const f = validFiles[i];
        try {
          await api.uploadDrop(f, {
            visibility: familyEnabled ? uploadVisibility : 'private',
            batchIndex: i + 1,
            batchTotal: validFiles.length,
            onProgress: handleEngineProgress,
          });
          okCount += 1;
        } catch (err) {
          if (isUploadCancelledError(err)) {
            onToast(t('upload.cancelled'));
            break;
          }
          onToast(err instanceof Error ? err.message : t('drop.uploadFailed', { name: f.name }));
        }
      }
      if (okCount > 0) {
        onToast(t('drop.uploadedShaToast', { count: okCount }));
        await loadList(true);
      }
    },
    [familyEnabled, handleEngineProgress, loadList, maxBytes, onToast, t, uploadVisibility],
  );

  // 桌面端原生文件拖放监听（携带真实本地路径，避免 WebView 复制大文件）
  useEffect(() => {
    if (!isDesktop) return;
    const onNativeDrop = async (ev: Event) => {
      const paths = (ev as CustomEvent<string[]>).detail;
      if (!Array.isArray(paths) || !paths.length) return;
      try {
        const uploaded = await uploadPathsToDrop(paths);
        if (uploaded.length > 0) {
          onToast(t('drop.uploadedSimpleToast', { count: uploaded.length }));
          await loadList(true);
        }
      } catch (err) {
        if (isUploadCancelledError(err)) {
          onToast(t('upload.cancelled'));
          return;
        }
        onToast(err instanceof Error ? uploadCancelledMessage(err) : t('drop.dropUploadFailed'));
      }
    };
    window.addEventListener('motely:native-file-drop', onNativeDrop);
    return () => window.removeEventListener('motely:native-file-drop', onNativeDrop);
  }, [isDesktop, loadList, onToast, t]);

  // ⌘V / Ctrl+V 粘贴上传（桌面端优先读 OS 文件剪贴板路径，Web 端读 clipboardData.files）
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        return;
      }
      if (isDesktop) {
        try {
          const paths = await readClipboardFilePaths();
          if (paths.length > 0) {
            e.preventDefault();
            const uploaded = await uploadPathsToDrop(paths);
            if (uploaded.length > 0) {
              onToast(t('drop.clipboardUploadToast', { count: uploaded.length }));
              await loadList(true);
            }
            return;
          }
        } catch {
          // 回退读取浏览器剪贴板
        }
      }
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length > 0) {
        e.preventDefault();
        await uploadBrowserFiles(files);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isDesktop, loadList, onToast, t, uploadBrowserFiles]);

  const handlePickUpload = async () => {
    if (isDesktop) {
      try {
        const res = await pickAndUploadDropFiles();
        if (res.length > 0) {
          onToast(t('drop.uploadedShaToast', { count: res.length }));
          await loadList(true);
        }
      } catch (err) {
        if (isUploadCancelledError(err)) {
          onToast(t('upload.cancelled'));
          return;
        }
        onToast(err instanceof Error ? uploadCancelledMessage(err) : t('drop.pickUploadFailed'));
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleCopyFileToClipboard = async (item: DropFile) => {
    setBusyId(item.id);
    try {
      await copyDropFileToClipboard(item.id, item.orig_name, item.sha256, item.size);
      onToast(t('drop.copiedClipboardToast', { name: item.orig_name }));
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.copyFileFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadSave = async (item: DropFile) => {
    setBusyId(item.id);
    try {
      if (isDesktop) {
        const saved = await downloadDropFileAndSave(item.id, item.orig_name, item.sha256, item.size);
        if (saved) {
          onToast(t('drop.verifiedSaveToast', { name: item.orig_name }));
          await loadList(true);
        }
      } else {
        const bytes = await downloadVerifiedBytes(
          `/api/drop/${encodeURIComponent(item.id)}/download`,
          item.sha256,
          item.size,
          handleEngineProgress,
          item.orig_name,
        );
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        await saveFile(new Blob([copy.buffer], { type: item.mime || 'application/octet-stream' }), item.orig_name);
        onToast(t('drop.verifiedDownloadToast', { name: item.orig_name }));
        await loadList(true);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.downloadFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (item: DropFile) => {
    try {
      await api.updateDrop(item.id, { pinned: !item.pinned });
      onToast(item.pinned ? t('drop.unpinnedToast') : t('drop.pinnedToast'));
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.pinUpdateFailed'));
    }
  };

  const handleToggleVisibility = async (item: DropFile) => {
    const nextVis = item.visibility === 'family' ? 'private' : 'family';
    try {
      await api.updateDrop(item.id, { visibility: nextVis });
      onToast(nextVis === 'family' ? t('drop.sharedFamilyToast') : t('drop.setPrivateToast'));
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.visUpdateFailed'));
    }
  };

  const handleSaveNote = async (item: DropFile) => {
    try {
      await api.updateDrop(item.id, { note: editingNoteText.trim() });
      setEditingNoteId(null);
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.noteSaveFailed'));
    }
  };

  const handleDelete = async (item: DropFile) => {
    try {
      await api.deleteDrop(item.id);
      onToast(t('drop.deletedToast', { name: item.orig_name }));
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.deleteFailed'));
    }
  };

  const handlePurgeExpired = async () => {
    try {
      const res = await api.purgeExpiredDrop();
      onToast(res.purged > 0 ? t('drop.purgedToast', { count: res.purged }) : t('drop.noExpiredToast'));
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.purgeFailed'));
    }
  };

  const openShareModal = async (item: DropFile) => {
    setShareTarget(item);
    setShareInfo(null);
    setShareLoading(true);
    try {
      const st = await api.getDropShare(item.id);
      if (st.active && st.share) {
        setShareInfo(st.share);
      }
    } catch {
      // ignore
    } finally {
      setShareLoading(false);
    }
  };

  const handleCreateShare = async () => {
    if (!shareTarget) return;
    setShareLoading(true);
    try {
      const maxDlNum = shareMaxDownloads === 'unlimited' ? null : Number(shareMaxDownloads) || 1;
      const created = await api.createDropShare(shareTarget.id, {
        ttl_hours: shareTtlHours,
        max_downloads: maxDlNum,
      });
      setShareInfo(created);
      onToast(t('drop.shareCreatedToast'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.shareCreateFailed'));
    } finally {
      setShareLoading(false);
    }
  };

  const handleRevokeShare = async () => {
    if (!shareTarget) return;
    setShareLoading(true);
    try {
      await api.revokeDropShare(shareTarget.id);
      setShareInfo(null);
      onToast(t('drop.shareRevokedToast'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('drop.shareRevokeFailed'));
    } finally {
      setShareLoading(false);
    }
  };

  const resolveShareUrl = useCallback(
    (rawUrl?: string): string => {
      if (!rawUrl) return '';
      if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
      if (rawUrl.startsWith('/')) {
        const origin = (baseUrl || window.location.origin).replace(/\/+$/, '');
        return `${origin}${rawUrl}`;
      }
      return rawUrl;
    },
    [baseUrl],
  );

  const activeTransfers = useMemo(() => Object.values(transfers), [transfers]);
  const resolvedShareUrl = resolveShareUrl(shareInfo?.share_url);

  return (
    <section
      className="drop-pane"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) {
          void uploadBrowserFiles(files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) void uploadBrowserFiles(files);
        }}
      />

      <header className="drop-head">
        <div className="drop-head-left">
          <div>
            <div className="k-label">// FILE DROP · END-TO-END SHA-256 VERIFIED</div>
            <h2>{t('drop.title')}</h2>
          </div>
        </div>
        <div className="drop-head-right">
          <div className="drop-stats mono">
            <span>{t('drop.statsCount', { count: stats.total_count })}</span>
            <span>·</span>
            <span>{formatBytes(stats.total_bytes)}</span>
            {stats.pinned_count > 0 && <span>{t('drop.statsPinned', { count: stats.pinned_count })}</span>}
          </div>
          {familyEnabled && (
            <div className="seg" title={t('drop.visPickerTitle')}>
              <button
                type="button"
                className={uploadVisibility === 'private' ? 'on' : ''}
                onClick={() => setUploadVisibility('private')}
              >
                {t('drop.visPrivate')}
              </button>
              <button
                type="button"
                className={uploadVisibility === 'family' ? 'on' : ''}
                onClick={() => setUploadVisibility('family')}
              >
                {t('drop.visFamily')}
              </button>
            </div>
          )}
          {isOwner && (
            <button type="button" className="btn-ghost" onClick={handlePurgeExpired} title={t('drop.purgeBtnTitle')}>
              <Trash2 size={14} /> {t('drop.purgeBtn')}
            </button>
          )}
          <button type="button" className="btn-ghost" onClick={() => void loadList()} title={t('drop.refreshTitle')}>
            <RefreshCw size={14} />
          </button>
          <button type="button" className="btn-red" onClick={() => void handlePickUpload()}>
            <Upload size={14} /> {t('drop.uploadBtn')}
          </button>
        </div>
      </header>

      <div
        className={`drop-zone${dragOver ? ' is-drag' : ''}`}
        onClick={() => void handlePickUpload()}
      >
        <ShieldCheck size={18} style={{ color: 'var(--red)', flex: 'none' }} />
        <div className="drop-zone-text">
          <b>{t('drop.dropzoneLine1')}<code>{isDesktop ? '⌘V / Ctrl+V' : 'Ctrl+V'}</code>{t('drop.dropzoneLine2')}</b>
          <span>
            {t('drop.dropzoneDesc', { limit: formatBytes(maxBytes) })}
          </span>
        </div>
      </div>

      {activeTransfers.length > 0 && (
        <div className="drop-transfers">
          {activeTransfers.map((tr) => (
            <div key={tr.id} className="drop-transfer-row">
              <span className="mono" style={{ fontSize: 11, color: 'var(--red)' }}>
                {tr.direction === 'upload' ? t('drop.dirUpload') : t('drop.dirDownload')}
              </span>
              <span className="drop-transfer-name">{tr.fileName}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                {tr.stage === 'hashing'
                  ? t('drop.stageHashing')
                  : tr.stage === 'verifying'
                    ? t('drop.stageVerifying')
                    : tr.stage === 'done'
                      ? t('drop.stageDone')
                      : tr.stage === 'cancelled'
                        ? t('upload.cancelled')
                        : `${tr.percent}% (${formatBytes(tr.doneBytes)} / ${formatBytes(tr.totalBytes)})`}
              </span>
              <div className="drop-progress-track">
                <div className="drop-progress-bar" style={{ width: `${tr.percent}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="drop-filters">
        <div className="drop-search">
          <Search size={14} style={{ color: 'var(--faint)' }} />
          <input
            placeholder={t('drop.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="icon-btn" onClick={() => setQuery('')}>
              <X size={13} />
            </button>
          )}
        </div>
        <div className="drop-tabs">
          {familyEnabled && (
            <div className="seg" style={{ marginRight: 6 }}>
              {(
                [
                  ['all', t('drop.scopeAll')],
                  ['mine', t('drop.scopeMine')],
                  ['family', t('drop.scopeFamily')],
                ] as const
              ).map(([s, lbl]) => (
                <button
                  key={s}
                  type="button"
                  className={scope === s ? 'on' : ''}
                  onClick={() => setScope(s)}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}
          {kindTabs.map((kt) => (
            <button
              key={kt.id}
              type="button"
              className={`drop-tab${kind === kt.id ? ' on' : ''}`}
              onClick={() => setKind(kt.id)}
            >
              {kt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="drop-list">
        {loading ? (
          <div className="drop-empty">
            <Loader2 size={20} className="spin" /> {t('drop.loading')}
          </div>
        ) : items.length === 0 ? (
          <div className="drop-empty">
            <Paperclip size={26} style={{ opacity: 0.4 }} />
            <div>{query || kind !== 'all' ? t('drop.emptyFiltered') : t('drop.emptyAll')}</div>
          </div>
        ) : (
          items.map((item) => {
            const thumbUrl = item.is_image
              ? resolveAssetUrl(`/api/drop/${encodeURIComponent(item.id)}/download?thumb=1`)
              : null;
            const fullImgUrl = item.is_image
              ? resolveAssetUrl(`/api/drop/${encodeURIComponent(item.id)}/download?inline=1`)
              : null;
            const isBusy = busyId === item.id;
            const isItemAuthor = !currentUserId || !item.owner_id || item.owner_id === currentUserId;
            const canModify = isItemAuthor || (isOwner && item.visibility === 'family');
            return (
              <article key={item.id} className="drop-card">
                <div
                  className="drop-thumb"
                  onClick={() => {
                    if (fullImgUrl) {
                      onOpenLightbox({
                        url: fullImgUrl,
                        thumbUrl: thumbUrl || undefined,
                        alt: item.orig_name,
                        fileName: item.orig_name,
                        mime: item.mime,
                        size: item.size,
                        source: { kind: 'drop-file', dropFile: item },
                      });
                    }
                  }}
                  style={{ cursor: fullImgUrl ? 'zoom-in' : 'default' }}
                >
                  {thumbUrl ? (
                    <img src={thumbUrl} alt={item.orig_name} loading="lazy" />
                  ) : (
                    kindIconFor(item.mime, item.is_image)
                  )}
                </div>

                <div className="drop-body">
                  <div className="drop-title-row">
                    <span className="drop-name" title={item.orig_name}>
                      {item.orig_name}
                    </span>
                    {familyEnabled && (
                      isItemAuthor ? (
                        <button
                          type="button"
                          className={`fam-pill ${item.visibility === 'family' ? 'edit' : 'private'}`}
                          onClick={() => void handleToggleVisibility(item)}
                          title={t('drop.toggleVisTitle')}
                        >
                          <Users size={11} />
                          {item.visibility === 'family' ? t('drop.pillFamily') : t('drop.pillPrivate')}
                        </button>
                      ) : item.visibility === 'family' ? (
                        <span className="fam-pill edit">
                          <Users size={11} />
                          {t('drop.pillFamilyFrom', { name: item.owner_name || t('drop.defaultMember') })}
                        </span>
                      ) : null
                    )}
                    <span className={`drop-badge${item.pinned ? ' is-pin' : ''}`}>
                      {formatExpiry(item.expires_at, item.pinned, t)}
                    </span>
                  </div>

                  <div className="drop-meta mono">
                    <span>{formatBytes(item.size)}</span>
                    <span>·</span>
                    <span>{item.source_device || t('drop.unknownDevice')}</span>
                    <span>·</span>
                    <span>{formatTimeShort(item.created_at)}</span>
                    <span>·</span>
                    <button
                      type="button"
                      className="drop-sha-btn"
                      title={t('drop.copyShaTitle', { sha: item.sha256 })}
                      onClick={() => {
                        void copyTextSafely(item.sha256);
                        onToast(t('drop.copiedShaToast'));
                      }}
                    >
                      sha256:{item.sha256.slice(0, 10)}
                    </button>
                    {item.download_count > 0 && <span>{t('drop.downloadCount', { count: item.download_count })}</span>}
                  </div>

                  {editingNoteId === item.id ? (
                    <div className="drop-note-edit">
                      <input
                        autoFocus
                        value={editingNoteText}
                        placeholder={t('drop.notePlaceholder')}
                        onChange={(e) => setEditingNoteText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSaveNote(item);
                          if (e.key === 'Escape') setEditingNoteId(null);
                        }}
                      />
                      <button type="button" className="btn-ghost" onClick={() => void handleSaveNote(item)}>
                        <Check size={13} /> {t('drop.saveBtn')}
                      </button>
                      <button type="button" className="btn-ghost" onClick={() => setEditingNoteId(null)}>
                        {t('drop.cancelBtn')}
                      </button>
                    </div>
                  ) : canModify ? (
                    <div
                      className="drop-note"
                      onClick={() => {
                        setEditingNoteId(item.id);
                        setEditingNoteText(item.note || '');
                      }}
                      title={t('drop.editNoteTitle')}
                    >
                      {item.note ? item.note : <span style={{ color: 'var(--faint)' }}>{t('drop.addNotePlaceholder')}</span>}
                    </div>
                  ) : item.note ? (
                    <div className="drop-note" style={{ cursor: 'default' }}>
                      {item.note}
                    </div>
                  ) : null}
                </div>

                <div className="drop-actions">
                  {isDesktop && (
                    <button
                      type="button"
                      className="btn-red"
                      disabled={isBusy}
                      onClick={() => void handleCopyFileToClipboard(item)}
                      title={t('drop.copyClipboardTitle')}
                    >
                      {isBusy ? <Loader2 size={13} className="spin" /> : <ClipboardCopy size={13} />}
                      {t('drop.copyFileBtn')}
                    </button>
                  )}
                  <button
                    type="button"
                    className={isDesktop ? 'btn-ghost' : 'btn-red'}
                    disabled={isBusy}
                    onClick={() => void handleDownloadSave(item)}
                    title={t('drop.downloadTitle')}
                  >
                    {isBusy && !isDesktop ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                    {isDesktop ? t('drop.saveAsBtn') : t('drop.verifiedDownloadBtn')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={isBusy}
                    onClick={() => onSendToNote(item)}
                    title={t('drop.sendToNoteTitle')}
                  >
                    <FilePlus2 size={13} />
                    {t('drop.sendToNoteBtn')}
                  </button>
                  {canModify && (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void handleTogglePin(item)}
                        title={item.pinned ? t('drop.pinTitleUnpin') : t('drop.pinTitlePin')}
                      >
                        {item.pinned ? <PinOff size={15} /> : <Pin size={15} />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void openShareModal(item)}
                        title={t('drop.shareBtnTitle')}
                      >
                        <Share2 size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void handleDelete(item)}
                        title={t('drop.deleteTitle')}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>

      {shareTarget && (
        <div className="modal-bg" onClick={() => setShareTarget(null)}>
          <div className="modal" style={{ width: 'min(480px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="k-label">// TEMPORARY DROP LINK</div>
              <button type="button" className="icon-btn" onClick={() => setShareTarget(null)}>
                <X size={16} />
              </button>
            </div>
            <h3 style={{ marginTop: 6, wordBreak: 'break-all' }}>{t('drop.shareTitle', { name: shareTarget.orig_name })}</h3>
            <p className="modal-sub">
              {t('drop.shareDesc')}
            </p>

            {shareLoading ? (
              <div style={{ padding: '18px 0', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--muted)' }}>
                <Loader2 size={15} className="spin" /> {t('drop.shareBusy')}
              </div>
            ) : shareInfo ? (
              <div style={{ marginTop: 14, display: 'grid', gap: 10 }}>
                {resolvedShareUrl ? (
                  <div className="drop-share-box">
                    <code style={{ flex: 1, wordBreak: 'break-all', fontSize: 12 }}>{resolvedShareUrl}</code>
                    <button
                      type="button"
                      className="btn-red"
                      onClick={() => {
                        if (!resolvedShareUrl) return;
                        void copyTextSafely(resolvedShareUrl);
                        onToast(t('drop.copiedShareUrlToast'));
                      }}
                    >
                      <Link2 size={13} /> {t('drop.copyLinkBtn')}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      title={t('drop.previewTitle')}
                      onClick={async () => {
                        if (!resolvedShareUrl) return;
                        try {
                          await openExternalUrl(resolvedShareUrl);
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : t('drop.previewFailed'));
                        }
                      }}
                    >
                      <ExternalLink size={13} /> {t('drop.previewBtn')}
                    </button>
                  </div>
                ) : (
                  <div className="drop-share-box" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {t('drop.shareAlreadyExists')}
                  </div>
                )}
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  {t('drop.shareDownloaded', { count: shareInfo.download_count })}
                  {shareInfo.max_downloads !== null ? t('drop.shareMaxCap', { max: shareInfo.max_downloads }) : t('drop.shareUnlimited')}
                  {shareInfo.expires_at ? t('drop.shareExpiresAt', { time: formatDateTime(shareInfo.expires_at) }) : ''}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn-ghost" onClick={() => void handleRevokeShare()}>
                    {t('drop.revokeLinkBtn')}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <label style={{ flex: 1, minWidth: 160, display: 'grid', gap: 4, fontSize: 12 }}>
                    <span>{t('drop.ttlLabel')}</span>
                    <select
                      className="st-input"
                      value={shareTtlHours}
                      onChange={(e) => setShareTtlHours(Number(e.target.value))}
                    >
                      <option value={1}>{t('drop.ttl1h')}</option>
                      <option value={24}>{t('drop.ttl24h')}</option>
                      <option value={72}>{t('drop.ttl72h')}</option>
                      <option value={168}>{t('drop.ttl168h')}</option>
                    </select>
                  </label>
                  <label style={{ flex: 1, minWidth: 160, display: 'grid', gap: 4, fontSize: 12 }}>
                    <span>{t('drop.maxDlLabel')}</span>
                    <select
                      className="st-input"
                      value={shareMaxDownloads}
                      onChange={(e) => setShareMaxDownloads(e.target.value)}
                    >
                      <option value="1">{t('drop.maxDl1')}</option>
                      <option value="5">{t('drop.maxDl5')}</option>
                      <option value="20">{t('drop.maxDl20')}</option>
                      <option value="unlimited">{t('drop.maxDlUnlimited')}</option>
                    </select>
                  </label>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn-ghost" onClick={() => setShareTarget(null)}>
                    {t('drop.cancelBtn')}
                  </button>
                  <button type="button" className="btn-red" onClick={() => void handleCreateShare()}>
                    <Share2 size={13} /> {t('drop.createShareBtn')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
