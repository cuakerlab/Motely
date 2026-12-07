import { useEffect, useState } from 'react';
import {
  Clipboard,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Share2,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { api, NoteShareInfo } from '../api/client';
import { openExternalUrl } from '../platform/bridge';
import { isDraftNoteId } from '../utils/noteSaveEngine';
import { copyTextSafely } from '../utils/mcpPrompt';
import {
  buildPublicShareUrl,
  formatShareMarkdown,
  formatSharePlainText,
} from '../utils/shareUtils';

interface ShareTarget {
  id: string;
  title: string;
  body_md: string;
  is_locked: boolean;
}

interface Props {
  open: boolean;
  note: ShareTarget | null;
  online: boolean;
  baseUrl: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}

type TtlOption = 1 | 7 | 30 | null;

const TTL_OPTIONS: Array<{ value: TtlOption; label: string }> = [
  { value: 1, label: '1 天' },
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: null, label: '永久' },
];

export function ShareModal({ open, note, online, baseUrl, onClose, onToast }: Props) {
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<NoteShareInfo | null>(null);
  const [ttlDays, setTtlDays] = useState<TtlOption>(7);

  useEffect(() => {
    if (!open || !note) return;
    setShare(null);
    if (!online || note.is_locked || isDraftNoteId(note.id)) return;
    let cancelled = false;
    setLoading(true);
    api
      .getNoteShare(note.id)
      .then((res) => {
        if (!cancelled) {
          setShare(res.active ? res.share : null);
        }
      })
      .catch(() => {
        if (!cancelled) setShare(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, note?.id, note?.is_locked, online]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !note) return null;

  const isDraft = isDraftNoteId(note.id);
  const publicUrl = share ? buildPublicShareUrl(baseUrl, share.token) : '';

  const copyPlainText = async () => {
    const txt = formatSharePlainText(note.title, note.body_md);
    const ok = await copyTextSafely(txt);
    onToast(ok ? '已复制纯文本到剪贴板，可直接粘贴到微信 / IM' : '复制失败，请检查剪贴板权限');
  };

  const copyMarkdown = async () => {
    const md = formatShareMarkdown({
      title: note.title,
      bodyMd: note.body_md,
      baseUrl: share ? baseUrl : undefined,
      shareToken: share?.token ?? null,
    });
    const ok = await copyTextSafely(md);
    onToast(
      ok
        ? share
          ? '已复制 Markdown（已替换公开图片链接并隐藏私密引用）'
          : '已复制 Markdown（已隐藏私密引用）'
        : '复制失败，请检查剪贴板权限',
    );
  };

  const copyTitleAndLink = async () => {
    if (!publicUrl) return;
    const title = note.title.trim() || '无标题';
    const ok = await copyTextSafely(`《${title}》\n${publicUrl}`);
    onToast(ok ? '已复制标题与免鉴权分享链接' : '复制失败，请检查剪贴板权限');
  };

  const handleUpsertShare = async (rotate = false) => {
    if (!online || note.is_locked || isDraft) return;
    const actionKey = rotate ? 'rotate' : share ? 'update' : 'create';
    setBusy(actionKey);
    try {
      const res = await api.upsertNoteShare(note.id, { ttl_days: ttlDays, rotate });
      const nextShare = res.active ? res.share : null;
      setShare(nextShare);
      if (nextShare) {
        const url = buildPublicShareUrl(baseUrl, nextShare.token);
        const copied = await copyTextSafely(url);
        if (rotate) {
          onToast(copied ? '已重置公开链接并复制到剪贴板（旧链接已失效）' : '已重置公开链接');
        } else if (actionKey === 'create') {
          onToast(copied ? '已创建免鉴权分享链接并复制到剪贴板' : '已创建公开分享链接');
        } else {
          onToast('已更新分享有效期');
        }
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : '操作分享链接失败');
    } finally {
      setBusy(null);
    }
  };

  const handleRevokeShare = async () => {
    if (!online) return;
    setBusy('revoke');
    try {
      await api.revokeNoteShare(note.id);
      setShare(null);
      onToast('已停止公开分享，原链接已立即失效');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '停止分享失败');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="modal-bg"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal share-modal">
        <button type="button" className="icon-btn modal-x" onClick={onClose} aria-label="关闭">
          <X size={16} />
        </button>

        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>
          // SHARE NOTE
        </div>
        <h3>分享《{note.title.trim() || '无标题'}》</h3>
        <p className="modal-sub">
          可一键复制到剪贴板快速粘贴，或生成免鉴权只读网页链接分享给他人。
        </p>

        {/* 模块 A：分享到剪贴板 */}
        <div className="share-sec">
          <div className="share-sec-head">
            <Clipboard size={14} />
            <span>分享到剪贴板</span>
          </div>
          <div className="share-acts">
            <button type="button" className="btn-red" onClick={() => void copyPlainText()}>
              <Copy size={13} /> 复制纯文本（微信 / IM）
            </button>
            <button type="button" className="btn-ghost" onClick={() => void copyMarkdown()}>
              <Copy size={13} /> 复制 Markdown
            </button>
            {share && (
              <button type="button" className="btn-ghost" onClick={() => void copyTitleAndLink()}>
                <Share2 size={13} /> 复制标题 + 链接
              </button>
            )}
          </div>
          <p className="share-hint">
            自动脱敏所有 <code>secret://</code> 保险库引用；若已开启公开链接，复制 Markdown 时会自动转为免鉴权图片地址。
          </p>
        </div>

        {/* 模块 B：免鉴权公开分享链接 */}
        <div className="share-sec">
          <div className="share-sec-head">
            <Globe size={14} />
            <span>免鉴权公开分享链接</span>
          </div>

          {note.is_locked ? (
            <div className="share-lock-tip">
              <Lock size={14} />
              <span>已上锁的 E2EE 私密笔记禁止创建免鉴权公开链接；本地解锁后仍可复制正文到剪贴板。</span>
            </div>
          ) : isDraft ? (
            <div className="share-lock-tip">
              <Loader2 size={14} className="spin" />
              <span>笔记正在后台同步保存中，稍等片刻即可创建公开链接。</span>
            </div>
          ) : !online ? (
            <div className="share-lock-tip">
              <Shield size={14} />
              <span>当前处于离线模式，联网后可创建或管理免鉴权公开分享链接。</span>
            </div>
          ) : (
            <>
              <div className="share-ttl-row">
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  有效期：
                </span>
                <div className="seg" role="group" aria-label="公开分享有效期">
                  {TTL_OPTIONS.map((opt) => (
                    <button
                      key={String(opt.value)}
                      type="button"
                      className={ttlDays === opt.value ? 'on' : ''}
                      onClick={() => setTtlDays(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {loading ? (
                <div className="share-lock-tip">
                  <Loader2 size={14} className="spin" />
                  <span>正在检查当前分享状态…</span>
                </div>
              ) : share ? (
                <div className="share-link-box">
                  <div className="share-url-row">
                    <input
                      type="text"
                      className="st-input share-url-input"
                      readOnly
                      value={publicUrl}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <button
                      type="button"
                      className="btn-red"
                      onClick={async () => {
                        const ok = await copyTextSafely(publicUrl);
                        onToast(ok ? '已复制公开分享链接' : '复制失败，请检查剪贴板权限');
                      }}
                    >
                      <Copy size={13} /> 复制链接
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={async () => {
                        if (!publicUrl) return;
                        try {
                          await openExternalUrl(publicUrl);
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : '打开预览链接失败');
                        }
                      }}
                    >
                      <ExternalLink size={13} /> 预览
                    </button>
                  </div>

                  <div className="share-meta mono">
                    {share.expires_at
                      ? `过期时间：${new Date(share.expires_at).toLocaleString()}`
                      : '当前设为永久有效（可随时停止分享）'}
                  </div>

                  <div className="share-acts" style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={busy !== null}
                      onClick={() => void handleUpsertShare(false)}
                    >
                      {busy === 'update' ? <Loader2 size={13} className="spin" /> : null}
                      更新有效期
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={busy !== null}
                      onClick={() => void handleUpsertShare(true)}
                    >
                      {busy === 'rotate' ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <RefreshCw size={13} />
                      )}
                      重置链接
                    </button>
                    <button
                      type="button"
                      className="btn-ghost danger"
                      disabled={busy !== null}
                      onClick={() => void handleRevokeShare()}
                    >
                      {busy === 'revoke' ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <Trash2 size={13} />
                      )}
                      停止分享
                    </button>
                  </div>
                </div>
              ) : (
                <div className="share-acts" style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn-red"
                    disabled={busy !== null}
                    onClick={() => void handleUpsertShare(false)}
                  >
                    {busy === 'create' ? (
                      <Loader2 size={13} className="spin" />
                    ) : (
                      <Share2 size={13} />
                    )}
                    创建免鉴权公开链接并复制
                  </button>
                </div>
              )}

              <p className="share-hint" style={{ marginTop: 10 }}>
                <Shield size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                安全隔离：访客仅可访问本篇正文与本篇内的非加密图片/附件，其他未分享笔记与图片始终受登录鉴权保护。
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
