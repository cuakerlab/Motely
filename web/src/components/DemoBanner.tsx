import { useI18n } from '../i18n';

interface Props {
  message: string;
  passphrase?: string | null;
  maxUploadBytes?: number | null;
}

export function DemoBanner({ message, passphrase, maxUploadBytes }: Props) {
  const { t } = useI18n();
  const mb =
    typeof maxUploadBytes === 'number' && maxUploadBytes > 0
      ? Math.max(1, Math.round(maxUploadBytes / (1024 * 1024)))
      : null;
  return (
    <div className="demo-banner" role="status">
      <strong>{t('demo.badge')}</strong>
      <span>{message}</span>
      {passphrase ? (
        <span>
          {t('demo.passphrase')} <code>{passphrase}</code>
        </span>
      ) : null}
      {mb ? <span>{t('demo.maxFileSize', { mb })}</span> : null}
    </div>
  );
}
