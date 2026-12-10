export function WaggleMark({ size = 26, title }: { size?: number; title?: string }) {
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
      <path d="M12 2.2 20.7 7.1 12 12 3.3 7.1 12 2.2Z" fill="var(--wg-brand)" />
      <path d="M3.3 8.3 12 13.2v8.6L3.3 16.9V8.3Z" fill="var(--wg-text)" opacity=".82" />
      <path d="M12 13.2l8.7-4.9v8.6L12 21.8v-8.6Z" fill="var(--wg-text)" opacity=".52" />
      <path d="M12 2.2 3.3 7.1M12 12l8.7-4.9M12 12v9.8M12 12 3.3 7.1" stroke="var(--wg-surface)" strokeWidth=".9" strokeLinecap="round" opacity=".7" />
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
