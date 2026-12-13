import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';

interface GroupNameModalProps {
  title: string;
  initial?: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}

/** 新建 / 重命名分组的轻量输入弹窗 */
export function GroupNameModal({ title, initial = '', onSubmit, onClose }: GroupNameModalProps) {
  const { t } = useI18n();
  const [name, setName] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setErr(t('app.groupNameRequired'));
      return;
    }
    if (trimmed.length > 80) {
      setErr(t('app.groupNameTooLong'));
      return;
    }
    onSubmit(trimmed);
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" style={{ width: 'min(420px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">// GROUP</div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <h3 style={{ marginTop: 6 }}>{title}</h3>
        <label className="modal-field">
          <span>{t('app.groupNamePlaceholder')}</span>
          <input
            ref={inputRef}
            value={name}
            maxLength={80}
            placeholder={t('app.groupNamePlaceholder')}
            onChange={(e) => {
              setName(e.target.value);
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
          <button type="button" className="btn-red" onClick={submit}>
            {t('app.groupSave')}
          </button>
        </div>
      </div>
    </div>
  );
}
