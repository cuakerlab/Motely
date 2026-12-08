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
import { useI18n } from '../i18n';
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

export function ShareModal({ open, note, online, baseUrl, onClose, onToast }: Props) {
  const { t, formatDateTime } = useI18n();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<NoteShareInfo | null>(null);
  const [ttlDays, setTtlDays] = useState<TtlOption>(7);

  const ttlOptions: Array<{ value: TtlOption; label: string }> = [
    { value: 1, label: t('share.ttl1d') },
    { value: 7, label: t('share.ttl7d') },
    { value: 30, label: t('share.ttl30d') },
    { value: null, label: t('share.ttlForever') },
  ];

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
    onToast(ok ? t('share.copiedPlain') : t('share.copyPermFailed'));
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
          ? t('share.copiedMdWithAssets')
          : t('share.copiedMdSanitized')
        : t('share.copyPermFailed'),
    );
  };

  const copyTitleAndLink = async () => {
    if (!publicUrl) return;
    const title = note.title.trim() || t('note.untitled');
    const ok = await copyTextSafely(`《${title}》\n${publicUrl}`);
    onToast(ok ? t('share.copiedTitleAndLink') : t('share.copyPermFailed'));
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
          onToast(copied ? t('share.rotatedAndCopied') : t('share.rotated'));
        } else if (actionKey === 'create') {
          onToast(copied ? t('share.createdAndCopied') : t('share.created'));
        } else {
          onToast(t('share.ttlUpdated'));
        }
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('share.upsertFailed'));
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
      onToast(t('share.revoked'));
    } catch (e) {
      onToast(e instanceof Error ? e.message : t('share.revokeFailed'));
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
        <button type="button" className="icon-btn modal-x" onClick={onClose} aria-label={t('common.close')}>
          <X size={16} />
        </button>

        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>
          // SHARE NOTE
        </div>
        <h3>{t('share.titlePrefix', { title: note.title.trim() || t('note.untitled') })}</h3>
        <p className="modal-sub">{t('share.sub')}</p>

        {/* 模块 A：分享到剪贴板 */}
        <div className="share-sec">
          <div className="share-sec-head">
            <Clipboard size={14} />
            <span>{t('share.sectionClipboard')}</span>
          </div>
          <div className="share-acts">
            <button type="button" className="btn-red" onClick={() => void copyPlainText()}>
              <Copy size={13} /> {t('share.copyPlainBtn')}
            </button>
            <button type="button" className="btn-ghost" onClick={() => void copyMarkdown()}>
              <Copy size={13} /> {t('ctx.copyMarkdown')}
            </button>
            {share && (
              <button type="button" className="btn-ghost" onClick={() => void copyTitleAndLink()}>
                <Share2 size={13} /> {t('share.copyTitleLinkBtn')}
              </button>
            )}
          </div>
          <p className="share-hint">
            {t('share.clipboardHintPrefix')}<code>secret://</code>{t('share.clipboardHintSuffix')}
          </p>
        </div>

        {/* 模块 B：免鉴权公开分享链接 */}
        <div className="share-sec">
          <div className="share-sec-head">
            <Globe size={14} />
            <span>{t('share.sectionPublicLink')}</span>
          </div>

          {note.is_locked ? (
            <div className="share-lock-tip">
              <Lock size={14} />
              <span>{t('share.lockedTip')}</span>
            </div>
          ) : isDraft ? (
            <div className="share-lock-tip">
              <Loader2 size={14} className="spin" />
              <span>{t('share.draftTip')}</span>
            </div>
          ) : !online ? (
            <div className="share-lock-tip">
              <Shield size={14} />
              <span>{t('share.offlineTip')}</span>
            </div>
          ) : (
            <>
              <div className="share-ttl-row">
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  {t('share.ttlLabel')}
                </span>
                <div className="seg" role="group" aria-label={t('share.ttlAria')}>
                  {ttlOptions.map((opt) => (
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
                  <span>{t('share.checkingStatus')}</span>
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
                        onToast(ok ? t('share.copiedLink') : t('share.copyPermFailed'));
                      }}
                    >
                      <Copy size={13} /> {t('share.copyLinkBtn')}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={async () => {
                        if (!publicUrl) return;
                        try {
                          await openExternalUrl(publicUrl);
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : t('share.openPreviewFailed'));
                        }
                      }}
                    >
                      <ExternalLink size={13} /> {t('share.previewBtn')}
                    </button>
                  </div>

                  <div className="share-meta mono">
                    {share.expires_at
                      ? t('share.expiresAt', { time: formatDateTime(share.expires_at) })
                      : t('share.permanentHint')}
                  </div>

                  <div className="share-acts" style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={busy !== null}
                      onClick={() => void handleUpsertShare(false)}
                    >
                      {busy === 'update' ? <Loader2 size={13} className="spin" /> : null}
                      {t('share.updateTtlBtn')}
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
                      {t('share.resetLinkBtn')}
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
                      {t('share.stopShareBtn')}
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
                    {t('share.createAndCopyBtn')}
                  </button>
                </div>
              )}

              <p className="share-hint" style={{ marginTop: 10 }}>
                <Shield size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                {t('share.securityNote')}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
