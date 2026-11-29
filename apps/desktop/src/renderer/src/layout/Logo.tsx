/** Logo Eundem : deux ondes concentriques qui se rejoignent (« le même ») — couleurs tirées des tokens. */
export function Logo({ size = 28, withName = false }: { size?: number; withName?: boolean }) {
  return (
    <span className="eu-logo" data-with-name={withName || undefined}>
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="eu-logo-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--eu-accent)" />
            <stop offset="1" stopColor="var(--eu-salon)" />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#eu-logo-grad)" />
        <path d="M9 20.5c2.2-5.2 4.4-7.8 7-7.8s4.8 2.6 7 7.8" fill="none" stroke="var(--eu-accent-contrast)" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="16" cy="21.5" r="2.4" fill="var(--eu-accent-contrast)" />
      </svg>
      {withName && <span className="eu-logo__name">Eundem</span>}
    </span>
  );
}
