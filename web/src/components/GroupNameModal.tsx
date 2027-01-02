import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';

interface GroupNameModalProps {
  title: string;
  initial?: string;
  /** 名称长度上限（字符数）；分组 80，笔记本 40 */
  maxLength?: number;
  /** 超出上限时的提示，缺省用分组文案 */
  tooLongText?: string;
  placeholder?: string;
  /** 弹窗左上角的分类标签，缺省为分组 */
  eyebrow?: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}

/** 新建 / 重命名分组或笔记本的轻量输入弹窗 */
export function GroupNameModal({
  title,
  initial = '',
  maxLength = 80,
  tooLongText,
  placeholder,
  eyebrow = '// GROUP',
  onSubmit,
  onClose,
}: GroupNameModalProps) {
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
    // 后端按 Unicode 字符计数，这里不能用 .length：UTF-16 会把 emoji 算成两个
    if (Array.from(trimmed).length > maxLength) {
      setErr(tooLongText ?? t('app.groupNameTooLong'));
      return;
    }
    onSubmit(trimmed);
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" style={{ width: 'min(420px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">{eyebrow}</div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <h3 style={{ marginTop: 6 }}>{title}</h3>
        <label className="modal-field">
          <span>{placeholder ?? t('app.groupNamePlaceholder')}</span>
          <input
            ref={inputRef}
            value={name}
            // 属性按 UTF-16 码元计数，放宽一倍只做输入上限，真正的长度校验看字符数
            maxLength={maxLength * 2}
            placeholder={placeholder ?? t('app.groupNamePlaceholder')}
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
