import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { generateTotpCode } from '../crypto/vaultCrypto';
import { useI18n } from '../i18n';

interface Props {
  secret: string;
  compact?: boolean;
  onCopy: (code: string) => void;
}

export function TotpLiveRow({ secret, compact = false, onCopy }: Props) {
  const { t } = useI18n();
  const [state, setState] = useState<{ code: string; remainingSec: number } | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    const tick = () => {
      void generateTotpCode(secret)
        .then((res) => {
          if (alive) {
            setState(res);
            setErr(false);
          }
        })
        .catch(() => {
          if (alive) setErr(true);
        });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [secret]);

  if (err) {
    return (
      <div className={compact ? 'sc-totp-inline' : 'vd-field'}>
        <span className="vf-k">{t('totp.label')}</span>
        <span className="mono" style={{ fontSize: 12, color: 'var(--red)' }}>{t('totp.invalidSecret')}</span>
      </div>
    );
  }

  const formatted = state ? `${state.code.slice(0, 3)} ${state.code.slice(3)}` : '--- ---';
  const rem = state?.remainingSec ?? 30;

  if (compact) {
    return (
      <button
        type="button"
        className="sc-btn"
        title={t('totp.clickToCopy', { sec: rem })}
        onClick={() => state && onCopy(state.code)}
      >
        <span className="mono">{formatted}</span>
        <span className="totp-rem">{rem}s</span>
      </button>
    );
  }

  return (
    <div className="vd-field">
      <span className="vf-k">{t('totp.title')}</span>
      <span className="vf-v totp-big mono">{formatted}</span>
      <span className="totp-ring mono">{rem}s</span>
      <div className="vf-acts">
        <button
          type="button"
          className="icon-btn"
          title={t('totp.copyTitle')}
          onClick={() => state && onCopy(state.code)}
        >
          <Copy size={14} />
        </button>
      </div>
    </div>
  );
}
