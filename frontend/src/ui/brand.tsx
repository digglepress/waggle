export function WaggleMark({ size = 24, title }: { size?: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <path d="M12 2.4 20.4 7.2 12 12 3.6 7.2 12 2.4Z" fill="var(--wg-glaucous)" />
      <path d="M3.6 8.4 12 13.2v8.4L3.6 16.8V8.4Z" fill="var(--wg-text)" opacity=".88" />
      <path d="M12 13.2l8.4-4.8v8.4L12 21.6v-8.4Z" fill="var(--wg-powder-blue)" opacity=".85" />
      <path
        d="M12 2.4 3.6 7.2M12 12l8.4-4.8M12 12v9.6M12 12 3.6 7.2"
        stroke="var(--wg-rail)"
        strokeWidth="1"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function WaggleWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="wg-brand-copy">
      <span className="wg-brand-name">Waggle</span>
      {!compact && <span className="wg-brand-tagline">Control plane</span>}
    </span>
  );
}
