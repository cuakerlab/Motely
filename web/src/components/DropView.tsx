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
import { downloadVerifiedBytes, type TransferProgress } from '../utils/transferEngine';
import type { LightboxPayload } from './ImageLightbox';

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

const KIND_TABS: Array<{ id: KindFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'document', label: '文档' },
  { id: 'archive', label: '压缩包' },
  { id: 'media', label: '音视频' },
  { id: 'other', label: '其他' },
];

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

function formatExpiry(expiresAt: number | null, pinned: boolean): string {
  if (pinned || expiresAt === null) return '永久保留';
  const diff = expiresAt - Date.now();
  if (diff <= 0) return '即将过期';
  const hours = Math.floor(diff / 3_600_000);
  if (hours >= 24) {
    const days = Math.ceil(hours / 24);
    return `${days} 天后过期`;
  }
  if (hours >= 1) return `${hours} 小时后过期`;
  const mins = Math.max(1, Math.ceil(diff / 60_000));
  return `${mins} 分钟后过期`;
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
  stage: 'hashing' | 'transferring' | 'verifying' | 'done';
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
  const isDesktop = isDesktopApp();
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
    if (item.stage === 'done') {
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
        onToast(err instanceof Error ? err.message : '加载文件中转站失败');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [familyEnabled, kind, onCountChange, onToast, query, scope],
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
          onToast(`「${f.name}」超过单文件上限 ${formatBytes(maxBytes)}`);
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
          onToast(err instanceof Error ? err.message : `上传「${f.name}」失败`);
        }
      }
      if (okCount > 0) {
        onToast(`已存入中转站（${okCount} 个文件已通过 SHA-256 校验）`);
        await loadList(true);
      }
    },
    [familyEnabled, handleEngineProgress, loadList, maxBytes, onToast, uploadVisibility],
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
          onToast(`已存入中转站（${uploaded.length} 个文件已校验）`);
          await loadList(true);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : '拖放上传失败');
      }
    };
    window.addEventListener('motely:native-file-drop', onNativeDrop);
    return () => window.removeEventListener('motely:native-file-drop', onNativeDrop);
  }, [isDesktop, loadList, onToast]);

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
              onToast(`已从系统剪贴板上传 ${uploaded.length} 个文件`);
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
  }, [isDesktop, loadList, onToast, uploadBrowserFiles]);

  const handlePickUpload = async () => {
    if (isDesktop) {
      try {
        const res = await pickAndUploadDropFiles();
        if (res.length > 0) {
          onToast(`已存入中转站（${res.length} 个文件已通过 SHA-256 校验）`);
          await loadList(true);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : '选择上传失败');
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleCopyFileToClipboard = async (item: DropFile) => {
    setBusyId(item.id);
    try {
      await copyDropFileToClipboard(item.id, item.orig_name, item.sha256, item.size);
      onToast(`已复制到系统剪贴板：${item.orig_name}（可直接 ⌘V / Ctrl+V 粘贴到目录）`);
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '复制文件失败');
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
          onToast(`已校验并保存：${item.orig_name}`);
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
        onToast(`已校验并下载：${item.orig_name}`);
        await loadList(true);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '下载失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (item: DropFile) => {
    try {
      await api.updateDrop(item.id, { pinned: !item.pinned });
      onToast(item.pinned ? '已取消永久保留（7 天后自动过期）' : '已设为永久保留');
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新保留状态失败');
    }
  };

  const handleToggleVisibility = async (item: DropFile) => {
    const nextVis = item.visibility === 'family' ? 'private' : 'family';
    try {
      await api.updateDrop(item.id, { visibility: nextVis });
      onToast(nextVis === 'family' ? '已共享给家庭成员可见' : '已设为仅自己可见');
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新可见范围失败');
    }
  };

  const handleSaveNote = async (item: DropFile) => {
    try {
      await api.updateDrop(item.id, { note: editingNoteText.trim() });
      setEditingNoteId(null);
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存备注失败');
    }
  };

  const handleDelete = async (item: DropFile) => {
    try {
      await api.deleteDrop(item.id);
      onToast(`已删除：${item.orig_name}`);
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handlePurgeExpired = async () => {
    try {
      const res = await api.purgeExpiredDrop();
      onToast(res.purged > 0 ? `已清理 ${res.purged} 个过期文件` : '暂无可清理的过期文件');
      await loadList(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '清理失败');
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
      onToast('已生成临时提取链接');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '生成分享链接失败');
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
      onToast('已撤销临时外链');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '撤销失败');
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
            <h2>文件中转站</h2>
          </div>
        </div>
        <div className="drop-head-right">
          <div className="drop-stats mono">
            <span>{stats.total_count} 项</span>
            <span>·</span>
            <span>{formatBytes(stats.total_bytes)}</span>
            {stats.pinned_count > 0 && <span>· {stats.pinned_count} 永久</span>}
          </div>
          {familyEnabled && (
            <div className="seg" title="选择新上传文件的可见范围">
              <button
                type="button"
                className={uploadVisibility === 'private' ? 'on' : ''}
                onClick={() => setUploadVisibility('private')}
              >
                存为私密
              </button>
              <button
                type="button"
                className={uploadVisibility === 'family' ? 'on' : ''}
                onClick={() => setUploadVisibility('family')}
              >
                共享给家庭
              </button>
            </div>
          )}
          {isOwner && (
            <button type="button" className="btn-ghost" onClick={handlePurgeExpired} title="立即清理已过期文件">
              <Trash2 size={14} /> 清理过期
            </button>
          )}
          <button type="button" className="btn-ghost" onClick={() => void loadList()} title="刷新列表">
            <RefreshCw size={14} />
          </button>
          <button type="button" className="btn-red" onClick={() => void handlePickUpload()}>
            <Upload size={14} /> 存入文件
          </button>
        </div>
      </header>

      <div
        className={`drop-zone${dragOver ? ' is-drag' : ''}`}
        onClick={() => void handlePickUpload()}
      >
        <ShieldCheck size={18} style={{ color: 'var(--red)', flex: 'none' }} />
        <div className="drop-zone-text">
          <b>拖拽文件到此处、点击选取，或直接按 <code>{isDesktop ? '⌘V / Ctrl+V' : 'Ctrl+V'}</code> 粘贴文件</b>
          <span>
            大文件自动走 2 MiB 分片断点续传，上传与取回全程逐块比对 SHA-256（单文件上限 {formatBytes(maxBytes)}）
          </span>
        </div>
      </div>

      {activeTransfers.length > 0 && (
        <div className="drop-transfers">
          {activeTransfers.map((t) => (
            <div key={t.id} className="drop-transfer-row">
              <span className="mono" style={{ fontSize: 11, color: 'var(--red)' }}>
                {t.direction === 'upload' ? '↑ 上传' : '↓ 下载'}
              </span>
              <span className="drop-transfer-name">{t.fileName}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                {t.stage === 'hashing'
                  ? '计算校验中…'
                  : t.stage === 'verifying'
                    ? '校验完整性…'
                    : t.stage === 'done'
                      ? '校验通过 ✓'
                      : `${t.percent}% (${formatBytes(t.doneBytes)} / ${formatBytes(t.totalBytes)})`}
              </span>
              <div className="drop-progress-track">
                <div className="drop-progress-bar" style={{ width: `${t.percent}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="drop-filters">
        <div className="drop-search">
          <Search size={14} style={{ color: 'var(--faint)' }} />
          <input
            placeholder="搜索文件名、备注、来源设备或 SHA-256…"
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
                  ['all', '全部'],
                  ['mine', '仅自己'],
                  ['family', '家庭共享'],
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
          {KIND_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`drop-tab${kind === t.id ? ' on' : ''}`}
              onClick={() => setKind(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="drop-list">
        {loading ? (
          <div className="drop-empty">
            <Loader2 size={20} className="spin" /> 正在加载中转站文件…
          </div>
        ) : items.length === 0 ? (
          <div className="drop-empty">
            <Paperclip size={26} style={{ opacity: 0.4 }} />
            <div>{query || kind !== 'all' ? '没有匹配的文件' : '中转站还是空的 — 在任意设备拷贝一个文件上来试试'}</div>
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
                          title="点击切换私密 / 家庭共享"
                        >
                          <Users size={11} />
                          {item.visibility === 'family' ? '家庭共享' : '仅自己'}
                        </button>
                      ) : item.visibility === 'family' ? (
                        <span className="fam-pill edit">
                          <Users size={11} />
                          家庭共享 · 来自 {item.owner_name || '成员'}
                        </span>
                      ) : null
                    )}
                    <span className={`drop-badge${item.pinned ? ' is-pin' : ''}`}>
                      {formatExpiry(item.expires_at, item.pinned)}
                    </span>
                  </div>

                  <div className="drop-meta mono">
                    <span>{formatBytes(item.size)}</span>
                    <span>·</span>
                    <span>{item.source_device || '未知设备'}</span>
                    <span>·</span>
                    <span>{formatTimeShort(item.created_at)}</span>
                    <span>·</span>
                    <button
                      type="button"
                      className="drop-sha-btn"
                      title={`点击复制完整 SHA-256：${item.sha256}`}
                      onClick={() => {
                        void copyTextSafely(item.sha256);
                        onToast('已复制完整 SHA-256 指纹');
                      }}
                    >
                      sha256:{item.sha256.slice(0, 10)}
                    </button>
                    {item.download_count > 0 && <span>· 下载 {item.download_count} 次</span>}
                  </div>

                  {editingNoteId === item.id ? (
                    <div className="drop-note-edit">
                      <input
                        autoFocus
                        value={editingNoteText}
                        placeholder="添加一句备注（如用途或接收设备）"
                        onChange={(e) => setEditingNoteText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSaveNote(item);
                          if (e.key === 'Escape') setEditingNoteId(null);
                        }}
                      />
                      <button type="button" className="btn-ghost" onClick={() => void handleSaveNote(item)}>
                        <Check size={13} /> 保存
                      </button>
                      <button type="button" className="btn-ghost" onClick={() => setEditingNoteId(null)}>
                        取消
                      </button>
                    </div>
                  ) : canModify ? (
                    <div
                      className="drop-note"
                      onClick={() => {
                        setEditingNoteId(item.id);
                        setEditingNoteText(item.note || '');
                      }}
                      title="点击编辑备注"
                    >
                      {item.note ? item.note : <span style={{ color: 'var(--faint)' }}>+ 添加备注…</span>}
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
                      title="校验下载后直接写入系统剪贴板，可在 Finder/资源管理器粘贴"
                    >
                      {isBusy ? <Loader2 size={13} className="spin" /> : <ClipboardCopy size={13} />}
                      复制文件
                    </button>
                  )}
                  <button
                    type="button"
                    className={isDesktop ? 'btn-ghost' : 'btn-red'}
                    disabled={isBusy}
                    onClick={() => void handleDownloadSave(item)}
                    title="校验字节长度与 SHA-256 后保存"
                  >
                    {isBusy && !isDesktop ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                    {isDesktop ? '另存为' : '校验下载'}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={isBusy}
                    onClick={() => onSendToNote(item)}
                    title="快捷发送到笔记（图片与普通文件均支持）"
                  >
                    <FilePlus2 size={13} />
                    发到笔记
                  </button>
                  {canModify && (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void handleTogglePin(item)}
                        title={item.pinned ? '改为 7 天后过期' : '设为永久保留'}
                      >
                        {item.pinned ? <PinOff size={15} /> : <Pin size={15} />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void openShareModal(item)}
                        title="生成临时外链 / 阅后即焚链接"
                      >
                        <Share2 size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void handleDelete(item)}
                        title="从服务器删除"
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
            <h3 style={{ marginTop: 6, wordBreak: 'break-all' }}>分享：{shareTarget.orig_name}</h3>
            <p className="modal-sub">
              生成无需登录的临时取件链接（支持 1 次下载即焚、到期自动失效与浏览器端 SHA-256 核对）。
            </p>

            {shareLoading ? (
              <div style={{ padding: '18px 0', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--muted)' }}>
                <Loader2 size={15} className="spin" /> 正在处理…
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
                        onToast('已复制临时取件链接');
                      }}
                    >
                      <Link2 size={13} /> 复制链接
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      title="在浏览器打开取件页"
                      onClick={async () => {
                        if (!resolvedShareUrl) return;
                        try {
                          await openExternalUrl(resolvedShareUrl);
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : '打开预览链接失败');
                        }
                      }}
                    >
                      <ExternalLink size={13} /> 预览
                    </button>
                  </div>
                ) : (
                  <div className="drop-share-box" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    当前已存在有效外链（出于安全考虑，完整提取链接仅在创建时显示一次；如需新链接可撤销后重生成）。
                  </div>
                )}
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  已下载 {shareInfo.download_count} 次
                  {shareInfo.max_downloads !== null ? ` / 上限 ${shareInfo.max_downloads} 次` : '（不限次数）'}
                  {shareInfo.expires_at ? ` · 有效期至 ${new Date(shareInfo.expires_at).toLocaleString()}` : ''}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn-ghost" onClick={() => void handleRevokeShare()}>
                    撤销链接
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <label style={{ flex: 1, minWidth: 160, display: 'grid', gap: 4, fontSize: 12 }}>
                    <span>有效期</span>
                    <select
                      className="st-input"
                      value={shareTtlHours}
                      onChange={(e) => setShareTtlHours(Number(e.target.value))}
                    >
                      <option value={1}>1 小时</option>
                      <option value={24}>24 小时</option>
                      <option value={72}>3 天</option>
                      <option value={168}>7 天</option>
                    </select>
                  </label>
                  <label style={{ flex: 1, minWidth: 160, display: 'grid', gap: 4, fontSize: 12 }}>
                    <span>下载次数限制</span>
                    <select
                      className="st-input"
                      value={shareMaxDownloads}
                      onChange={(e) => setShareMaxDownloads(e.target.value)}
                    >
                      <option value="1">1 次（下载后即焚）</option>
                      <option value="5">5 次</option>
                      <option value="20">20 次</option>
                      <option value="unlimited">不限次数</option>
                    </select>
                  </label>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn-ghost" onClick={() => setShareTarget(null)}>
                    取消
                  </button>
                  <button type="button" className="btn-red" onClick={() => void handleCreateShare()}>
                    <Share2 size={13} /> 生成取件链接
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
