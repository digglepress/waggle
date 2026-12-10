import type { ReactNode } from 'react';
import {
  AlertTriangle, ArrowRight, CheckCircle2, CircleSlash, Inbox, RefreshCw, Search, ShieldAlert,
} from 'lucide-react';

import {
  WaggleAlert, WaggleAnchor, WaggleButton, WaggleCard, WaggleGroup, WaggleModal, WaggleSkeleton,
  WaggleStack, WaggleText, WaggleTextInput, WaggleTitle,
} from './primitives';

/* ------------------------------- Headers ------------------------------- */

export function PageHeader({ title, subtitle, description, eyebrow, meta, actions }: {
  title: string;
  subtitle?: string;
  description?: string;
  eyebrow?: string;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="wg-page-header">
      <div className="wg-page-heading">
        {eyebrow && <p className="wg-eyebrow">{eyebrow}</p>}
        <h1 className="wg-page-title">{title}</h1>
        {(description || subtitle) && (
          <p className="wg-page-description">{description ?? subtitle}</p>
        )}
        {meta && <div className="wg-page-meta">{meta}</div>}
      </div>
      {actions && <div className="wg-page-actions">{actions}</div>}
    </header>
  );
}

export function SectionHeader({ title, hint, actions }: {
  title: string;
  hint?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="wg-section-head">
      <div>
        <h2 className="wg-section-title">{title}</h2>
        {hint && <p className="wg-section-hint">{hint}</p>}
      </div>
      {actions && <div className="wg-page-actions">{actions}</div>}
    </div>
  );
}

export function Section({ title, hint, actions, children, label }: {
  title?: string;
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
  label?: string;
}) {
  return (
    <section className="wg-section" aria-label={label ?? title}>
      {title && <SectionHeader title={title} hint={hint} actions={actions} />}
      {children}
    </section>
  );
}

/* -------------------------------- Cards -------------------------------- */

export function Metric({ label, value, hint, icon }: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode;
}) {
  return (
    <article className="wg-metric">
      <span className="wg-metric-label">{icon}{label}</span>
      <strong className="wg-metric-value">{value}</strong>
      {hint && <span className="wg-metric-hint">{hint}</span>}
    </article>
  );
}

export function ResourceRow({ title, href, detail, trailing, meta }: {
  title: string;
  href?: string;
  detail?: string;
  trailing?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="wg-resource-row">
      <div className="wg-list-main">
        {href
          ? <a className="wg-list-title" href={href}>{title}</a>
          : <span className="wg-list-title">{title}</span>}
        {detail && <p className="wg-list-detail">{detail}</p>}
        {meta && <div className="wg-page-meta">{meta}</div>}
      </div>
      {trailing && <div className="wg-list-trailing">{trailing}</div>}
    </div>
  );
}

export function KeyValue({ children, columns = 2 }: { children: ReactNode; columns?: 1 | 2 }) {
  return (
    <dl className="wg-facts" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {children}
    </dl>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="wg-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function ProgressMeter({ value, max, label }: { value: number; max: number; label?: string }) {
  const percent = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const tone = percent === 100 ? 'success' : percent > 0 ? 'warning' : 'danger';
  return (
    <div>
      <div className="wg-meter" data-tone={tone === 'success' ? undefined : tone}
        role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}
        aria-label={label ?? `${value} of ${max}`}>
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/* ------------------------------- Status -------------------------------- */

const success = new Set(['ready', 'running', 'healthy', 'completed', 'success', 'active', 'deployed', 'done']);
const info = new Set(['starting', 'deploying', 'queued', 'scheduled', 'updating', 'new', 'created', 'queued for deploy']);
const warning = new Set(['preparing', 'pending', 'converging', 'restarting', 'paused', 'waiting', 'warning']);
const danger = new Set(['failed', 'error', 'dead', 'rejected', 'unhealthy', 'cancelled', 'unavailable']);

type Tone = 'neutral' | 'success' | 'info' | 'warning' | 'danger' | 'brand';

export function statusTone(state: string): Tone {
  const value = state.trim().toLowerCase();
  if (success.has(value)) return 'success';
  if (info.has(value)) return 'info';
  if (warning.has(value)) return 'warning';
  if (danger.has(value)) return 'danger';
  return 'neutral';
}

export function humanizeState(state: string) {
  const value = state.trim().replace(/[-_]+/g, ' ');
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Unknown';
}

export function StatusBadge({ state, label, tone }: { state: string; label?: string; tone?: Tone }) {
  const resolved = tone ?? statusTone(state);
  return (
    <span className="wg-badge" data-tone={resolved === 'neutral' ? undefined : resolved}>
      <span className="wg-badge-dot" aria-hidden="true" />
      {label ?? humanizeState(state)}
    </span>
  );
}

/* ---------------------------- Empty/loading ---------------------------- */

export function EmptyState({ icon, title, description, actions, tone }: {
  icon?: ReactNode;
  title: string;
  description?: string;
  actions?: ReactNode;
  tone?: 'danger';
}) {
  return (
    <section className="wg-state" data-tone={tone} aria-label={title}>
      <span className="wg-state-icon" aria-hidden="true">{icon ?? <Inbox size={21} />}</span>
      <h2 className="wg-state-title">{title}</h2>
      {description && <p className="wg-state-description">{description}</p>}
      {actions && <div className="wg-state-actions">{actions}</div>}
    </section>
  );
}

export function LoadingState({ label = 'Loading', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" aria-label={label}>
      <WaggleStack gap="sm">
        <WaggleSkeleton height={44} radius="md" />
        {Array.from({ length: rows }, (_, index) => (
          <WaggleSkeleton key={index} height={58} radius="md" />
        ))}
      </WaggleStack>
    </div>
  );
}

export function ErrorState({ title = 'This page could not load', description, onRetry, retryLabel = 'Try again' }: {
  title?: string;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <section className="wg-state" data-tone="danger" role="alert">
      <span className="wg-state-icon" aria-hidden="true"><AlertTriangle size={21} /></span>
      <h2 className="wg-state-title">{title}</h2>
      <p className="wg-state-description">{description ?? 'Waggle could not reach the control plane. Check your connection and try again.'}</p>
      {onRetry && (
        <div className="wg-state-actions">
          <WaggleButton variant="default" onClick={onRetry} leftSection={<RefreshCw size={15} />}>{retryLabel}</WaggleButton>
        </div>
      )}
    </section>
  );
}

export function MissingState({ description = 'The resource may have been deleted, or you may not have access to it.' }: { description?: string }) {
  return (
    <EmptyState
      icon={<CircleSlash size={21} />}
      title="Resource not found"
      description={description}
      actions={<WaggleButton component="a" href="/apps/">Back to projects</WaggleButton>}
    />
  );
}

export function UnavailableState({ description = 'Your account does not have permission to view this resource.' }: { description?: string }) {
  return (
    <EmptyState
      icon={<ShieldAlert size={21} />}
      title="Access denied"
      description={description}
      actions={<WaggleButton component="a" href="/">Back to dashboard</WaggleButton>}
    />
  );
}

export function PartialNotice({ title = 'Some data could not be loaded', children, onRetry }: {
  title?: string;
  children: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <WaggleAlert color="yellow" title={title} icon={<AlertTriangle size={17} />}>
      <WaggleGroup justify="space-between" align="center">
        <WaggleText size="sm">{children}</WaggleText>
        {onRetry && <WaggleButton size="xs" variant="default" onClick={onRetry}>Retry</WaggleButton>}
      </WaggleGroup>
    </WaggleAlert>
  );
}

/* ------------------------------- Controls ------------------------------ */

export function SearchField({ value, onChange, label = 'Search', placeholder }: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
}) {
  return (
    <div className="wg-search" role="search">
      <Search size={15} aria-hidden="true" />
      <WaggleTextInput
        aria-label={label}
        placeholder={placeholder ?? label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}

export function FormActions({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="wg-form-actions">
      {children}
      {hint && <span className="wg-help">{hint}</span>}
    </div>
  );
}

export function FormSection({ title, description, children, actions }: {
  title?: string;
  description?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="wg-card">
      {title && (
        <div className="wg-card-head">
          <div>
            <h2 className="wg-card-title">{title}</h2>
            {description && <p className="wg-card-hint">{description}</p>}
          </div>
        </div>
      )}
      <div className="wg-card-body">{children}</div>
      {actions && <div className="wg-card-foot">{actions}</div>}
    </section>
  );
}

export function ConfirmDialog({ opened, onClose, onConfirm, title, description, confirmLabel, busy }: {
  opened: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  busy?: boolean;
}) {
  // Modal keeps focus inside the dialog and restores it to the trigger on close.
  return (
    <WaggleDialogShell opened={opened} onClose={onClose} title={title}>
      <WaggleStack gap="md">
        <div className="wg-confirm-copy">{description}</div>
        <WaggleGroup justify="flex-end" gap="sm">
          <WaggleButton variant="default" onClick={onClose} disabled={busy}>Cancel</WaggleButton>
          <WaggleButton color="red" onClick={onConfirm} loading={busy} disabled={busy}>{confirmLabel}</WaggleButton>
        </WaggleGroup>
      </WaggleStack>
    </WaggleDialogShell>
  );
}

function WaggleDialogShell({ opened, onClose, title, children }: {
  opened: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <WaggleModal opened={opened} onClose={onClose} title={title}>
      {children}
    </WaggleModal>
  );
}

/* ------------------------------- Tabs ---------------------------------- */

export type ResourceTab = { label: string; href: string; current?: boolean };

export function ResourceTabs({ items, label = 'Resource sections' }: {
  items: ResourceTab[];
  label?: string;
}) {
  return (
    <nav className="wg-tabs" aria-label={label}>
      {items.map((item) => (
        <a key={item.href} className="wg-tab" href={item.href} aria-current={item.current ? 'page' : undefined}>
          {item.label}
        </a>
      ))}
    </nav>
  );
}

/* ----------------------------- Check list ------------------------------ */

export function Checklist({ items }: { items: { label: string; done: boolean }[] }) {
  return (
    <ul className="wg-list">
      {items.map((item) => (
        <li className="wg-list-item" key={item.label}>
          <span style={{ color: item.done ? 'var(--wg-success)' : 'var(--wg-text-subtle)' }} aria-hidden="true">
            {item.done ? <CheckCircle2 size={17} /> : <ArrowRight size={17} />}
          </span>
          <span className="wg-list-main"><span className="wg-list-title">{item.label}</span></span>
        </li>
      ))}
    </ul>
  );
}

export function InlineError({ children }: { children: ReactNode }) {
  return <p className="wg-inline-error" role="alert"><AlertTriangle size={14} aria-hidden="true" />{children}</p>;
}

export { WaggleAnchor, WaggleCard, WaggleStack, WaggleTitle };
