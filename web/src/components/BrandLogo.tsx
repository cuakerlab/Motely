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
        <rect x="16" y="16" width="480" height="480" rx="112" fill="#F43D3F" />
        <path
          d="M138 104h186l76 76v202c0 14.36-11.64 26-26 26H138c-14.36 0-26-11.64-26-26V130c0-14.36 11.64-26 26-26z"
          fill="#FAF6EE"
        />
        <path d="M324 104v52c0 13.25 10.75 24 24 24h52z" fill="#DFD5C2" />
        <path
          d="M160 356V196h38l58 84 58-84h38v160h-36v-88l-50 70h-20l-50-70v88h-36z"
          fill="#0F0E15"
        />
        <circle cx="256" cy="332" r="12" fill="#F43D3F" />
        <path d="M251 336h10l3 22h-16z" fill="#F43D3F" />
      </svg>
    </span>
  );
}
