import { Link, useNavigate } from 'react-router-dom';
import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  AlertTriangle, ArrowRight, Check, CheckCircle2, CircleSlash, Copy, Download,
  Inbox, RefreshCw, Search, ShieldAlert, WrapText,
} from 'lucide-react';

import {
  BumbleCDAlert, BumbleCDAnchor, BumbleCDButton, BumbleCDCard, BumbleCDGroup, BumbleCDModal,
  BumbleCDNativeSelect, BumbleCDProgress, BumbleCDSimpleGrid, BumbleCDSkeleton, BumbleCDStack, BumbleCDText, BumbleCDTextInput, BumbleCDTitle,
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

export function Section({ id, title, hint, actions, children, label }: {
  id?: string;
  title?: string;
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
  label?: string;
}) {
  return (
    <section id={id} className="wg-section" aria-label={label ?? title}>
      {title && <SectionHeader title={title} hint={hint} actions={actions} />}
      {children}
    </section>
  );
}

/* ----------------------------- Status Band ----------------------------- */

export type BandItem = {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode;
  tone?: Tone;
};

export function StatusBand({ items, label = 'Operational summary' }: {
  items: BandItem[];
  label?: string;
}) {
  return (
    <section className="wg-band" aria-label={label}>
      {items.map((item) => (
        <div className="wg-band-cell" key={item.label} data-tone={item.tone}>
          <span className="wg-band-label">{item.icon}{item.label}</span>
          <strong className="wg-band-value">{item.value}</strong>
          {item.hint && <span className="wg-band-hint">{item.hint}</span>}
        </div>
      ))}
    </section>
  );
}

/* --------------------------- Replica Gauge ----------------------------- */

export function ReplicaGauge({ running, desired }: { running: number; desired: number }) {
  const slots = Math.min(Math.max(desired, 0), 12);
  const healthy = desired > 0 && running === desired;
  const tone = desired === 0 ? 'neutral' : healthy ? 'success' : running > 0 ? 'warning' : 'danger';

  return (
    <div className="wg-gauge" data-tone={tone} aria-label={`${running} of ${desired} replicas running`}>
      <span className="wg-gauge-ratio">{running} / {desired}</span>
      {slots > 0 && (
        <span className="wg-gauge-cells" aria-hidden="true">
          {Array.from({ length: slots }, (_, idx) => (
            <span key={idx} className="wg-gauge-cell" data-filled={idx < running ? 'true' : 'false'} />
          ))}
        </span>
      )}
    </div>
  );
}

/* ---------------------------- Phase Stepper ---------------------------- */

export type PhaseStep = {
  key: string;
  label: string;
  state: 'done' | 'active' | 'pending' | 'failed';
};

export function PhaseStepper({ steps, label = 'Progress' }: { steps: PhaseStep[]; label?: string }) {
  return (
    <ol className="wg-stepper" aria-label={label}>
      {steps.map((step, index) => (
        <li key={step.key} className="wg-step" data-state={step.state}>
          <span className="wg-step-index" aria-hidden="true">{index + 1}</span>
          <span className="wg-step-label">{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

/* ---------------------------- Filter Chips ----------------------------- */

export function FilterChips<T extends string>({
  options, value, onChange, label = 'Filter',
}: {
  options: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (next: T) => void;
  label?: string;
}) {
  return (
    <div className="wg-chips" role="group" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className="wg-chip"
          aria-pressed={opt.value === value}
          onClick={() => onChange(opt.value)}
        >
          <span>{opt.label}</span>
          {opt.count !== undefined && <span className="wg-chip-count">{opt.count}</span>}
        </button>
      ))}
    </div>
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

export function PanelCard({ title, hint, actions, footer, children }: {
  title?: string;
  hint?: string;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="wg-card">
      {title && (
        <div className="wg-card-head">
          <div>
            <h2 className="wg-card-title">{title}</h2>
            {hint && <p className="wg-card-hint">{hint}</p>}
          </div>
          {actions && <div className="wg-page-actions">{actions}</div>}
        </div>
      )}
      <div className="wg-card-body">{children}</div>
      {footer && <div className="wg-card-foot">{footer}</div>}
    </section>
  );
}

export function ResourceRow({ title, href, detail, trailing, meta, monoTitle }: {
  title: string;
  href?: string;
  detail?: string;
  trailing?: ReactNode;
  meta?: ReactNode;
  monoTitle?: boolean;
}) {
  return (
    <div className="wg-resource-row">
      <div className="wg-list-main">
        {href
          ? <Link className={monoTitle ? 'wg-list-title wg-mono' : 'wg-list-title'} to={href}>{title}</Link>
          : <span className={monoTitle ? 'wg-list-title wg-mono' : 'wg-list-title'}>{title}</span>}
        {detail && <p className="wg-list-detail">{detail}</p>}
        {meta && <div className="wg-page-meta">{meta}</div>}
      </div>
      {trailing && <div className="wg-list-trailing">{trailing}</div>}
    </div>
  );
}

export function TimelineRow({ title, href, detail, badge, state }: {
  title: string;
  href?: string;
  detail?: string;
  badge: ReactNode;
  state: string;
}) {
  const tone = statusTone(state);
  return (
    <li className="wg-timeline-item" data-tone={tone}>
      <span className="wg-timeline-node" aria-hidden="true" />
      <div className="wg-timeline-body">
        <div className="wg-list-main">
          {href
            ? <Link className="wg-list-title" to={href}>{title}</Link>
            : <span className="wg-list-title">{title}</span>}
          {detail && <p className="wg-list-detail wg-mono">{detail}</p>}
        </div>
        <div className="wg-list-trailing">{badge}</div>
      </div>
    </li>
  );
}

export function KeyValue({ children, columns = 2 }: { children: ReactNode; columns?: 1 | 2 }) {
  return (
    <dl className="wg-facts" data-columns={columns}>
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
    <div
      className="wg-meter"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-label={label ?? `${value} of ${max}`}
    >
      <BumbleCDProgress value={percent} color={tone === 'success' ? 'green' : tone === 'warning' ? 'yellow' : 'red'} size="xs" radius="xl" />
    </div>
  );
}

/* ------------------------------- Status -------------------------------- */

const success = new Set(['ready', 'running', 'healthy', 'completed', 'success', 'active', 'deployed', 'done']);
const info = new Set(['starting', 'deploying', 'queued', 'scheduled', 'updating', 'new', 'created', 'queued for deploy']);
const warning = new Set(['preparing', 'pending', 'converging', 'restarting', 'paused', 'waiting', 'warning', 'drain', 'draining']);
const danger = new Set(['failed', 'error', 'dead', 'rejected', 'unhealthy', 'cancelled', 'unavailable', 'offline']);

export type Tone = 'neutral' | 'success' | 'info' | 'warning' | 'danger' | 'brand';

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

/* ------------------------------ Console -------------------------------- */

export function ConsoleView({
  title, meta, content, emptyText = 'No output yet.', label, size = 'tall', wrap: initialWrap = true,
  filterable = false, downloadHref, actions, footer,
}: {
  title?: string;
  meta?: string;
  content: string;
  emptyText?: string;
  label: string;
  size?: 'compact' | 'tall';
  wrap?: boolean;
  filterable?: boolean;
  downloadHref?: string;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(initialWrap);
  const [filter, setFilter] = useState('');

  const { displayed, lineSummary } = useMemo(() => {
    if (!content) return { displayed: '', lineSummary: '0 lines' };
    const lines = content.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    const needle = filter.trim().toLowerCase();
    if (!needle) {
      return { displayed: content, lineSummary: `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}` };
    }
    const matched = lines.filter((line) => line.toLowerCase().includes(needle));
    return {
      displayed: matched.join('\n'),
      lineSummary: `${matched.length} / ${lines.length} lines`,
    };
  }, [content, filter]);

  async function copyText() {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Clipboard API may be unavailable in restricted contexts. */
    }
  }

  return (
    <section className="wg-console-frame" aria-label={label}>
      <div className="wg-console-bar">
        <div className="wg-console-title-wrap">
          {title && <span className="wg-console-title">{title}</span>}
          {meta && <span className="wg-console-meta">{meta}</span>}
          {content && <span className="wg-console-meta">{lineSummary}</span>}
        </div>
        <div className="wg-console-actions">
          {filterable && (
            <input
              type="search"
              className="wg-console-filter"
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
              placeholder="Grep output…"
              aria-label={`Filter ${label.toLowerCase()}`}
              spellCheck={false}
            />
          )}
          <button
            type="button"
            className="wg-console-btn"
            aria-pressed={wrap}
            onClick={() => setWrap((prev) => !prev)}
            title={wrap ? 'Disable line wrapping' : 'Enable line wrapping'}
          >
            <WrapText size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{wrap ? 'Wrap' : 'No wrap'}</span>
          </button>
          {actions}
          {downloadHref && (
            <a className="wg-console-btn" href={downloadHref}>
              <Download size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Download</span>
            </a>
          )}
          <button
            type="button"
            className="wg-console-btn"
            onClick={() => void copyText()}
            disabled={!content}
            aria-label={copied ? 'Copied output' : `Copy ${label.toLowerCase()}`}
          >
            {copied
              ? <Check size={13} strokeWidth={1.75} aria-hidden="true" />
              : <Copy size={13} strokeWidth={1.75} aria-hidden="true" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre
        className="wg-console"
        data-size={size}
        data-wrap={wrap ? 'true' : 'false'}
        tabIndex={0}
        aria-label={label}
      >
        {displayed || (filter.trim() ? `No lines match "${filter}".` : emptyText)}
      </pre>
      {footer && <div className="wg-console-foot">{footer}</div>}
    </section>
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
      <span className="wg-state-icon" aria-hidden="true">{icon ?? <Inbox size={20} strokeWidth={1.75} />}</span>
      <h2 className="wg-state-title">{title}</h2>
      {description && <p className="wg-state-description">{description}</p>}
      {actions && <div className="wg-state-actions">{actions}</div>}
    </section>
  );
}

export function LoadingState({ label = 'Loading', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" aria-label={label}>
      <BumbleCDStack gap="sm">
        <BumbleCDSkeleton height={44} radius="md" />
        {Array.from({ length: rows }, (_, index) => (
          <BumbleCDSkeleton key={index} height={54} radius="md" />
        ))}
      </BumbleCDStack>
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
      <span className="wg-state-icon" aria-hidden="true"><AlertTriangle size={20} strokeWidth={1.75} /></span>
      <h2 className="wg-state-title">{title}</h2>
      <p className="wg-state-description">{description ?? 'BumbleCD could not reach the control plane. Check your connection and try again.'}</p>
      {onRetry && (
        <div className="wg-state-actions">
          <BumbleCDButton variant="default" onClick={onRetry} leftSection={<RefreshCw size={15} strokeWidth={1.75} />}>{retryLabel}</BumbleCDButton>
        </div>
      )}
    </section>
  );
}

export function MissingState({ description = 'The resource may have been deleted, or you may not have access to it.' }: { description?: string }) {
  return (
    <EmptyState
      icon={<CircleSlash size={20} strokeWidth={1.75} />}
      title="Resource not found"
      description={description}
      actions={<BumbleCDButton component={Link} to="/apps/">Back to projects</BumbleCDButton>}
    />
  );
}

export function UnavailableState({ description = 'Your account does not have permission to view this resource.' }: { description?: string }) {
  return (
    <EmptyState
      icon={<ShieldAlert size={20} strokeWidth={1.75} />}
      title="Access denied"
      description={description}
      actions={<BumbleCDButton component={Link} to="/">Back to dashboard</BumbleCDButton>}
    />
  );
}

export function PartialNotice({ title = 'Some data could not be loaded', children, onRetry }: {
  title?: string;
  children: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <BumbleCDAlert color="yellow" title={title} icon={<AlertTriangle size={16} strokeWidth={1.75} />}>
      <BumbleCDGroup justify="space-between" align="center">
        <BumbleCDText size="sm">{children}</BumbleCDText>
        {onRetry && <BumbleCDButton size="xs" variant="default" onClick={onRetry}>Retry</BumbleCDButton>}
      </BumbleCDGroup>
    </BumbleCDAlert>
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
      <Search size={15} strokeWidth={1.75} aria-hidden="true" />
      <BumbleCDTextInput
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

export function FormFieldGrid({ children, cols = { base: 1, sm: 2, lg: 3 } }: {
  children: ReactNode;
  cols?: ComponentProps<typeof BumbleCDSimpleGrid>['cols'];
}) {
  return <BumbleCDSimpleGrid cols={cols}>{children}</BumbleCDSimpleGrid>;
}

export function FormActions({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="wg-form-actions">
      {children}
      {hint && <span className="wg-help">{hint}</span>}
    </div>
  );
}

export function StickyActionBar({ dirty, hint, children }: {
  dirty: boolean;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="wg-sticky-bar" data-dirty={dirty ? 'true' : 'false'}>
      <div className="wg-sticky-bar-status">
        <span className="wg-sticky-dot" aria-hidden="true" />
        <span>{dirty ? (hint ?? 'Unsaved changes') : 'All changes saved'}</span>
      </div>
      <div className="wg-sticky-bar-actions">{children}</div>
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

export function ConfirmDialog({ opened, onClose, onConfirm, title, description, confirmLabel, busy, tone = 'danger' }: {
  opened: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  tone?: 'danger' | 'brand';
}) {
  return (
    <BumbleCDDialogShell opened={opened} onClose={onClose} title={title}>
      <BumbleCDStack gap="md">
        <div className="wg-confirm-copy">{description}</div>
        <BumbleCDGroup justify="flex-end" gap="sm">
          <BumbleCDButton variant="default" onClick={onClose} disabled={busy}>Cancel</BumbleCDButton>
          <BumbleCDButton
            color={tone === 'danger' ? 'red' : undefined}
            onClick={onConfirm}
            loading={busy}
            disabled={busy}
          >
            {confirmLabel}
          </BumbleCDButton>
        </BumbleCDGroup>
      </BumbleCDStack>
    </BumbleCDDialogShell>
  );
}

function BumbleCDDialogShell({ opened, onClose, title, children }: {
  opened: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <BumbleCDModal opened={opened} onClose={onClose} title={title}>
      {children}
    </BumbleCDModal>
  );
}

/* ------------------------------- Tabs ---------------------------------- */

export type ResourceTab = { label: string; href: string; current?: boolean };

export function ResourceTabs({ items, label = 'Resource sections' }: {
  items: ResourceTab[];
  label?: string;
}) {
  const navigate = useNavigate();
  const strip = useRef<HTMLElement>(null);
  const active = items.find(item => item.current)?.href;
  useLayoutEffect(() => {
    const container = strip.current;
    const tab = container?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!container || !tab) return;
    const reveal = () => {
      const bounds = container.getBoundingClientRect();
      const selected = tab.getBoundingClientRect();
      if (selected.left < bounds.left || selected.right > bounds.right) {
        container.scrollLeft += selected.left - bounds.left - (bounds.width - selected.width) / 2;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [active]);
  return (
    <nav ref={strip} className="wg-tabs" aria-label={label}>
      <BumbleCDNativeSelect className="wg-tab-picker" aria-label={label} value={active ?? ''}
        data={items.map(item => ({ value: item.href, label: item.label }))}
        onChange={event => void navigate(event.currentTarget.value)} />
      {items.map((item) => (
        <Link key={item.href} className="wg-tab" to={item.href} aria-current={item.current ? 'page' : undefined}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/* ----------------------------- Pagination ------------------------------ */

export function PaginationControls({ page, pages, onPage, buildHref }: {
  page: number;
  pages: number;
  onPage?: (nextPage: number) => void;
  buildHref?: (nextPage: number) => string;
}) {
  if (pages <= 1) return null;
  const prev = Math.max(1, page - 1);
  const next = Math.min(pages, page + 1);
  return (
    <nav className="wg-pagination" aria-label="Pagination">
      {buildHref ? (
        <>
          {page > 1
            ? <BumbleCDButton component={Link} to={buildHref(prev)} variant="default" size="xs">Previous</BumbleCDButton>
            : <BumbleCDButton variant="default" size="xs" disabled>Previous</BumbleCDButton>}
          <span className="wg-count">Page {page} of {pages}</span>
          {page < pages
            ? <BumbleCDButton component={Link} to={buildHref(next)} variant="default" size="xs">Next</BumbleCDButton>
            : <BumbleCDButton variant="default" size="xs" disabled>Next</BumbleCDButton>}
        </>
      ) : (
        <>
          <BumbleCDButton variant="default" size="xs" disabled={page <= 1} onClick={() => onPage?.(prev)}>Previous</BumbleCDButton>
          <span className="wg-count">Page {page} of {pages}</span>
          <BumbleCDButton variant="default" size="xs" disabled={page >= pages} onClick={() => onPage?.(next)}>Next</BumbleCDButton>
        </>
      )}
    </nav>
  );
}

/* ----------------------------- Check list ------------------------------ */

export function Checklist({ items }: { items: { label: string; done: boolean }[] }) {
  return (
    <ul className="wg-list">
      {items.map((item) => (
        <li className="wg-list-item" key={item.label}>
          <span className={`wg-checklist-state${item.done ? ' is-done' : ''}`} aria-hidden="true">
            {item.done ? <CheckCircle2 size={17} strokeWidth={1.75} /> : <ArrowRight size={17} strokeWidth={1.75} />}
          </span>
          <span className="wg-list-main"><span className="wg-list-title">{item.label}</span></span>
        </li>
      ))}
    </ul>
  );
}

export function InlineError({ children }: { children: ReactNode }) {
  return <p className="wg-inline-error" role="alert"><AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />{children}</p>;
}

export { BumbleCDAnchor, BumbleCDCard, BumbleCDStack, BumbleCDTitle };
