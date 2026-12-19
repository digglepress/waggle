import { Database, Globe2, Moon, Server, Sun } from 'lucide-react';

import { BumbleCDText } from '@/ui';

export function AuthProductPanel({
  scheme,
  onToggleScheme,
}: {
  scheme: 'light' | 'dark';
  onToggleScheme: () => void;
}) {
  return (
    <aside className="wg-auth-product-panel" aria-labelledby="auth-product-title">
      <div className="wg-auth-product-toolbar">
        <button
          type="button"
          className="wg-auth-theme"
          onClick={onToggleScheme}
          aria-label={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {scheme === 'dark' ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
          <span>{scheme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
      </div>

      <div className="wg-auth-product-card">
        <div className="wg-auth-product-heading">
          <div>
            <h2 id="auth-product-title">Operate the whole cluster</h2>
          </div>
        </div>

        <div className="wg-auth-product-preview" aria-label="BumbleCD workspace preview">
          <div className="wg-auth-preview-bar"><span>Workspace</span><span className="wg-auth-preview-muted">Control plane</span></div>
          <div className="wg-auth-preview-row">
            <span className="wg-auth-preview-icon"><Server size={15} aria-hidden="true" /></span>
            <span><strong>Applications</strong><small>Deploy and monitor services</small></span>
          </div>
          <div className="wg-auth-preview-row">
            <span className="wg-auth-preview-icon"><Globe2 size={15} aria-hidden="true" /></span>
            <span><strong>Domains</strong><small>Route traffic to services</small></span>
          </div>
          <div className="wg-auth-preview-row">
            <span className="wg-auth-preview-icon"><Database size={15} aria-hidden="true" /></span>
            <span><strong>Backups</strong><small>Protect managed databases</small></span>
          </div>
        </div>

        <h3>One place for service operations</h3>
        <BumbleCDText>Keep deployments, domains, logs, and backups close to the work.</BumbleCDText>
        <div className="wg-auth-product-dots" aria-hidden="true"><span className="is-active" /><span /><span /></div>
      </div>
    </aside>
  );
}
