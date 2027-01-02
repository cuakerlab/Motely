import { useId } from 'react';

export function CuakerLabIcon({
  size = 16,
  variant = 'bare',
  className,
}: {
  size?: number;
  variant?: 'dark' | 'bare';
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const isDark = variant === 'dark';
  const cGradId = `cl-c-${uid}`;
  const bgGradId = `cl-bg-${uid}`;
  const rimGradId = `cl-rim-${uid}`;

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
      <defs>
        <linearGradient id={cGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#EF4444" />
          <stop offset="100%" stopColor="#DC2626" />
        </linearGradient>
        {isDark && (
          <>
            <linearGradient id={bgGradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#232A34" />
              <stop offset="100%" stopColor="#11151B" />
            </linearGradient>
            <linearGradient id={rimGradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#94A3B8" stopOpacity="0.72" />
              <stop offset="50%" stopColor="#475569" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#334155" stopOpacity="0.88" />
            </linearGradient>
          </>
        )}
      </defs>
      {isDark && (
        <rect
          x="22"
          y="22"
          width="468"
          height="468"
          rx="108"
          fill={`url(#${bgGradId})`}
          stroke={`url(#${rimGradId})`}
          strokeWidth="12"
        />
      )}
      <path
        d="M 387 164 A 160 160 0 1 0 387 348 L 337.6 298.6 A 92 92 0 1 1 337.6 213.4 Z"
        fill={`url(#${cGradId})`}
      />
      <path d="M 204 234 H 408 L 364 278 H 204 Z" fill="#06B6D4" />
    </svg>
  );
}
