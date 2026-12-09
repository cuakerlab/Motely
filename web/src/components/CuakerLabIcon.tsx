export function CuakerLabIcon({
  size = 16,
  variant = 'dark',
  className,
}: {
  size?: number;
  variant?: 'dark' | 'bare';
  className?: string;
}) {
  const isDark = variant === 'dark';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={isDark ? '0 0 512 512' : '80 80 352 352'}
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      style={{ display: 'inline-block', flexShrink: 0 }}
    >
      {isDark && (
        <rect
          x="16"
          y="16"
          width="480"
          height="480"
          rx="112"
          fill="#0B0C0E"
          stroke="#FFFFFF"
          strokeOpacity="0.16"
          strokeWidth="2"
        />
      )}
      <path
        d="M 387 164 A 160 160 0 1 0 387 348 L 337.6 298.6 A 92 92 0 1 1 337.6 213.4 Z"
        fill="#F8FAFC"
      />
      <path d="M 204 234 H 408 L 364 278 H 204 Z" fill="#06B6D4" />
    </svg>
  );
}
