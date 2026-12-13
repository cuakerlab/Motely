import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';

interface TitleHintModalProps {
  /** 当前已有的线索（可为空） */
  initial?: string;
  onSubmit: (hint: string | null) => void;
  onClose: () => void;
}

/**
 * 为已上锁的私密笔记设置「标题线索」。
 *
 * 上锁后服务端只保存统一占位符标题，多篇私密笔记在列表里无法区分；
 * 这里允许用户显式保留一段短标题线索（明文标题与正文仍只存在于本机密文中）。
 * 传空字符串表示清除线索。
 */
export function TitleHintModal({ initial = '', onSubmit, onClose }: TitleHintModalProps) {
  const { t } = useI18n();
  const [hint, setHint] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = () => {
    const trimmed = hint.trim();
    if (trimmed.length > 80) {
      setErr(t('app.titleHintTooLong'));
      return;
    }
    onSubmit(trimmed || null);
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" style={{ width: 'min(420px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">// E2EE HINT</div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <h3 style={{ marginTop: 6 }}>{t('app.titleHintModalTitle')}</h3>
        <p className="modal-sub" style={{ marginTop: 6 }}>{t('app.titleHintModalDesc')}</p>
        <label className="modal-field">
          <span>{t('app.titleHintPlaceholder')}</span>
          <input
            ref={inputRef}
            value={hint}
            maxLength={80}
            placeholder={t('app.titleHintPlaceholder')}
            onChange={(e) => {
              setHint(e.target.value);
              if (err) setErr(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>
        {err && (
          <p className="modal-sub" style={{ color: 'var(--red)' }}>
            {err}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button type="button" className="btn-ghost" onClick={onClose}>
            {t('app.groupCancel')}
          </button>
          {initial && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => onSubmit(null)}
              title={t('app.titleHintClearTip')}
            >
              {t('app.titleHintClear')}
            </button>
          )}
          <button type="button" className="btn-red" onClick={submit}>
            {t('app.groupSave')}
          </button>
        </div>
      </div>
    </div>
  );
}
