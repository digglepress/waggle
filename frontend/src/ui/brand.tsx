export function BumbleCDMark({ size = 24, title }: { size?: number; title?: string }) {
  return <img src="/static/bumblecd.png" width={size} height={size} alt={title ?? ''} />;
}

export function BumbleCDWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="wg-brand-copy">
      <span className="wg-brand-name">BumbleCD</span>
      {!compact && <span className="wg-brand-tagline">Control plane</span>}
    </span>
  );
}
