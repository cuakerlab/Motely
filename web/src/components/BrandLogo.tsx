export function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 512 512"
        width={size}
        height={size}
        style={{ display: 'block' }}
      >
        <defs>
          <linearGradient id="motelyBgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#0B1324" />
            <stop offset="55%" stopColor="#132038" />
            <stop offset="100%" stopColor="#0E1729" />
          </linearGradient>
          <radialGradient id="motelyBgGlow" cx="50%" cy="42%" r="55%">
            <stop offset="0%" stopColor="#253D66" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#0B1324" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="motelyPaperGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#EEF2F7" />
          </linearGradient>
          <linearGradient id="motelyFoldGrad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#CBD5E1" />
            <stop offset="100%" stopColor="#DCE4EE" />
          </linearGradient>
          <linearGradient id="motelyGoldLeft" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#D97706" />
            <stop offset="100%" stopColor="#B45309" />
          </linearGradient>
          <linearGradient id="motelyGoldRight" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#FBBF24" />
          </linearGradient>
        </defs>

        <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#motelyBgGrad)" />
        <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#motelyBgGlow)" />

        <path
          d="M126 106h194l76 76v232c0 13.25-10.75 24-24 24H126c-13.25 0-24-10.75-24-24V130c0-13.25 10.75-24 24-24z"
          fill="#050912"
          opacity="0.38"
          transform="translate(0, 10)"
        />
        <path
          d="M126 102h194l76 76v232c0 13.25-10.75 24-24 24H126c-13.25 0-24-10.75-24-24V126c0-13.25 10.75-24 24-24z"
          fill="url(#motelyPaperGrad)"
        />
        <path d="M320 178h76l-76-76z" fill="url(#motelyFoldGrad)" />
        <path d="M320 178h76l-76 13z" fill="#94A3B8" opacity="0.22" />

        <rect x="160" y="202" width="34" height="158" rx="3" fill="#0F172A" />
        <rect x="318" y="202" width="34" height="158" rx="3" fill="#0F172A" />
        <polygon points="160,202 196,202 256,284 256,318 242,318" fill="url(#motelyGoldLeft)" />
        <polygon points="244,296 256,280 262,288 250,304" fill="#0F172A" opacity="0.18" />
        <polygon points="316,202 352,202 270,318 256,318 256,284" fill="url(#motelyGoldRight)" />
        <circle cx="256" cy="350" r="11" fill="url(#motelyGoldLeft)" />
      </svg>
    </span>
  );
}
