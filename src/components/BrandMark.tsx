/**
 * Built-in brand mark — four inline SVG variants, one per visual style.
 * CSS (src/themes.css) reveals the variant matching html[data-theme].
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={"brand-mark" + (className ? ` ${className}` : "")} aria-hidden="true">
      <svg data-bm="gold" viewBox="0 0 40 40">
        <rect x="1.6" y="1.6" width="36.8" height="36.8" rx="8" fill="#131118" stroke="#c9a45f" strokeOpacity=".65" />
        <g fill="none" stroke="#e6c98f" strokeWidth="1.6" strokeLinejoin="round">
          <path d="M20 9.2 29.2 12.8v6.6c0 5.2-3.8 9.3-9.2 11.4-5.4-2.1-9.2-6.2-9.2-11.4v-6.6L20 9.2Z" />
          <circle cx="20" cy="18.2" r="2.5" />
        </g>
        <path d="M20 20.7v3.5" stroke="#e6c98f" strokeWidth="1.9" strokeLinecap="round" />
      </svg>

      <svg data-bm="paper" viewBox="0 0 40 40">
        <rect x="2" y="2" width="36" height="36" rx="6" fill="#c8401f" />
        <rect x="4.4" y="4.4" width="31.2" height="31.2" rx="4" fill="none" stroke="#fbf3e4" strokeOpacity=".55" strokeWidth=".9" />
        <text
          x="20"
          y="27.6"
          textAnchor="middle"
          fontFamily="Palatino Linotype, Georgia, SimSun, serif"
          fontSize="23"
          fontWeight="700"
          fill="#fbf3e4"
        >
          V
        </text>
      </svg>

      <svg data-bm="glass" viewBox="0 0 40 40">
        <defs>
          <linearGradient id="vbGlassBrandGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#6366f1" />
            <stop offset="1" stopColor="#a855f7" />
          </linearGradient>
        </defs>
        <rect x="1.6" y="1.6" width="36.8" height="36.8" rx="12" fill="url(#vbGlassBrandGrad)" />
        <g fill="none" stroke="#ffffff" strokeWidth="1.6" strokeLinejoin="round">
          <path d="M20 9.2 29.2 12.8v6.6c0 5.2-3.8 9.3-9.2 11.4-5.4-2.1-9.2-6.2-9.2-11.4v-6.6L20 9.2Z" />
          <circle cx="20" cy="18.2" r="2.5" />
        </g>
        <path d="M20 20.7v3.5" stroke="#ffffff" strokeWidth="1.9" strokeLinecap="round" />
      </svg>

      <svg data-bm="heritage" viewBox="0 0 40 40">
        <rect x="1.6" y="1.6" width="36.8" height="36.8" rx="4" fill="#17362b" stroke="#c9a45c" strokeOpacity=".85" />
        <g fill="none" stroke="#e3c586" strokeWidth="1.6" strokeLinejoin="round">
          <path d="M20 9.2 29.2 12.8v6.6c0 5.2-3.8 9.3-9.2 11.4-5.4-2.1-9.2-6.2-9.2-11.4v-6.6L20 9.2Z" />
          <circle cx="20" cy="18.2" r="2.5" />
        </g>
        <path d="M20 20.7v3.5" stroke="#e3c586" strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    </span>
  );
}
