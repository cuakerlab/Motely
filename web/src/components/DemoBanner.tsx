interface Props {
  message: string;
  passphrase?: string | null;
  maxUploadBytes?: number | null;
}

export function DemoBanner({ message, passphrase, maxUploadBytes }: Props) {
  const mb =
    typeof maxUploadBytes === 'number' && maxUploadBytes > 0
      ? Math.max(1, Math.round(maxUploadBytes / (1024 * 1024)))
      : null;
  return (
    <div className="demo-banner" role="status">
      <strong>公开演示</strong>
      <span>{message}</span>
      {passphrase ? (
        <span>
          访问口令 <code>{passphrase}</code>
        </span>
      ) : null}
      {mb ? <span>单文件上限 {mb} MB</span> : null}
    </div>
  );
}
