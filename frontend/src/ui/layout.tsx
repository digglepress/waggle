import { Link, useNavigate } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Command, CornerDownLeft, KeyRound, Menu, Moon, Plus, Search, Server, Sun, X,
} from 'lucide-react';

import type { Bootstrap } from '@/lib/api/contracts';
import { navigationFor, roleLabel } from '@/lib/routes';
import { BumbleCDMark, BumbleCDWordmark } from './brand';
import type { ResourceTab } from './patterns';
import { ResourceTabs } from './patterns';
import { BumbleCDModal, BumbleCDTextInput } from './primitives';

export type Crumb = { label: string; href: string | null };

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  if (items.length === 0) return <span className="wg-topbar-title">Control plane</span>;
  return (
    <ol className="wg-breadcrumbs" aria-label="Breadcrumb">
      {items.map((item, index) => {
        const current = index === items.length - 1;
        return (
          <li key={`${item.label}-${index}`}>
            {index > 0 && <span className="wg-breadcrumb-sep" aria-hidden="true">/</span>}
            {item.href ? (
              <Link className="wg-breadcrumb-link" to={item.href} aria-current={current ? 'page' : undefined}>
                {item.label}
              </Link>
            ) : (
              <span aria-current={current ? 'page' : undefined}>{item.label}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function focusableInside(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.offsetParent !== null);
}

type PaletteEntry = {
  id: string;
  label: string;
  group: string;
  href?: string;
  action?: () => void;
  hint?: string;
};

function CommandPalette({
  opened, onClose, bootstrap, scheme, onToggleScheme,
}: {
  opened: boolean;
  onClose: () => void;
  bootstrap: Bootstrap;
  scheme: 'light' | 'dark';
  onToggleScheme: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);

  const entries = useMemo<PaletteEntry[]>(() => {
    const navItems = navigationFor(bootstrap).flatMap((group) =>
      group.items.map((item) => ({
        id: 'nav-' + item.href,
        label: item.label,
        group: group.label,
        href: item.href,
        hint: item.href,
      })),
    );
    const quick: PaletteEntry[] = [
      ...(bootstrap.staff
        ? [
            { id: 'act-new-project', label: 'Create new project', group: 'Actions', href: '/apps/projects/new/', hint: '/apps/projects/new/' },
            { id: 'act-add-server', label: 'Add server over SSH', group: 'Actions', href: '/servers/add/', hint: '/servers/add/' },
          ]
        : []),
      { id: 'act-password', label: 'Account & change password', group: 'Actions', href: '/password/change/', hint: '/password/change/' },
      {
        id: 'act-theme',
        label: scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        group: 'Preferences',
        action: () => { onToggleScheme(); onClose(); },
        hint: 'Theme',
      },
    ];
    return [...navItems, ...quick];
  }, [bootstrap, onClose, onToggleScheme, scheme]);

  const needle = query.trim().toLowerCase();
  const filtered = entries.filter((item) =>
    !needle || item.label.toLowerCase().includes(needle) || item.group.toLowerCase().includes(needle),
  );
  const clampedIndex = Math.min(selected, Math.max(0, filtered.length - 1));

  function runEntry(entry: PaletteEntry | undefined) {
    if (!entry) return;
    if (entry.action) {
      entry.action();
    } else if (entry.href) {
      onClose();
      void navigate(entry.href);
    }
  }

  return (
    <BumbleCDModal
      opened={opened}
      onClose={() => { setQuery(''); setSelected(0); onClose(); }}
      title="Jump to destination"
      size="md"
    >
      <div
        className="wg-palette"
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setSelected((prev) => Math.min(filtered.length - 1, prev + 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setSelected((prev) => Math.max(0, prev - 1));
          } else if (event.key === 'Enter' && filtered.length > 0) {
            event.preventDefault();
            runEntry(filtered[clampedIndex]);
          }
        }}
      >
        <div className="wg-palette-search">
          <Search size={15} strokeWidth={1.75} aria-hidden="true" />
          <BumbleCDTextInput
            aria-label="Filter destinations and commands"
            placeholder="Type a screen, route, or command…"
            value={query}
            onChange={(event) => { setQuery(event.currentTarget.value); setSelected(0); }}
            data-autofocus
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="wg-palette-list" role="listbox" aria-label="Destinations">
          {filtered.length === 0 ? (
            <p className="wg-palette-empty">No matching destinations.</p>
          ) : (
            filtered.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={idx === clampedIndex}
                className="wg-palette-item"
                data-active={idx === clampedIndex ? 'true' : 'false'}
                onMouseEnter={() => setSelected(idx)}
                onClick={() => runEntry(entry)}
              >
                <span className="wg-palette-group">{entry.group}</span>
                <span className="wg-palette-label">{entry.label}</span>
                {entry.hint && <span className="wg-palette-hint">{entry.hint}</span>}
              </button>
            ))
          )}
        </div>
        <div className="wg-palette-foot">
          <span><CornerDownLeft size={12} strokeWidth={1.75} aria-hidden="true" /> Open</span>
          <span>↑↓ Navigate</span>
          <span>Esc Close</span>
        </div>
      </div>
    </BumbleCDModal>
  );
}

export function AppFrame({
  bootstrap, path, scheme, navigationOpen, onToggleNavigation, onCloseNavigation,
  onToggleScheme, breadcrumbs, tabs, messages, children,
}: {
  bootstrap: Bootstrap;
  path: string;
  scheme: 'light' | 'dark';
  navigationOpen: boolean;
  onToggleNavigation: () => void;
  onCloseNavigation: () => void;
  onToggleScheme: () => void;
  breadcrumbs: Crumb[];
  tabs: ResourceTab[];
  messages: Bootstrap['messages'];
  children: ReactNode;
}) {
  const burger = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLAnchorElement>(null);
  const wasOpen = useRef(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener('keydown', onShortcut);
    return () => document.removeEventListener('keydown', onShortcut);
  }, []);

  useEffect(() => {
    if (navigationOpen) {
      document.body.style.overflow = 'hidden';
      (closeBtn.current ?? firstLink.current)?.focus();
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          onCloseNavigation();
          return;
        }
        if (event.key === 'Tab') {
          const items = focusableInside(sidebar.current);
          if (items.length === 0) return;
          const first = items[0]!;
          const last = items[items.length - 1]!;
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      };
      document.addEventListener('keydown', onKeyDown);
      wasOpen.current = true;
      return () => {
        document.removeEventListener('keydown', onKeyDown);
        document.body.style.overflow = '';
      };
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      burger.current?.focus();
    }
    document.body.style.overflow = '';
    return undefined;
  }, [navigationOpen, onCloseNavigation]);

  const groups = navigationFor(bootstrap);
  const initials = bootstrap.username.slice(0, 1).toUpperCase();

  return (
    <div className="wg-app">
      <a className="wg-skip" href="#main-content">Skip to content</a>

      <aside
        ref={sidebar}
        id="bumblecd-navigation"
        className="wg-sidebar"
        data-open={navigationOpen}
        aria-label="Main navigation"
      >
        <div className="wg-brand-bar">
          <Link className="wg-brand" to="/" aria-label="BumbleCD dashboard">
            <BumbleCDMark size={22} />
            <BumbleCDWordmark />
            <span className="wg-brand-version">v{bootstrap.version}</span>
          </Link>
          <button
            ref={closeBtn}
            type="button"
            className="wg-icon-button wg-drawer-close"
            aria-label="Close navigation"
            onClick={onCloseNavigation}
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="wg-rail-jump">
          <button
            type="button"
            className="wg-jump-trigger"
            onClick={() => { onCloseNavigation(); setPaletteOpen(true); }}
            aria-label="Quick jump"
          >
            <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Quick jump…</span>
            <kbd className="wg-kbd">Ctrl K</kbd>
          </button>
        </div>

        <nav className="wg-nav" aria-label="Primary">
          {groups.map((group, groupIndex) => (
            <div className="wg-nav-group" key={group.label}>
              <span className="wg-nav-heading">{group.label}</span>
              <ul className="wg-nav-list">
                {group.items.map(({ label, href, icon: Icon }, index) => {
                  const active = href === path;
                  return (
                    <li key={href}>
                      <Link
                        ref={groupIndex === 0 && index === 0 ? firstLink : undefined}
                        className="wg-nav-link"
                        to={href}
                        aria-current={active ? 'page' : undefined}
                        onClick={onCloseNavigation}
                      >
                        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>{label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="wg-sidebar-foot">
          <div className="wg-user">
            <span className="wg-avatar" aria-hidden="true">{initials}</span>
            <span className="wg-user-copy">
              <span className="wg-user-name">{bootstrap.username}</span>
              <span className="wg-user-role">{roleLabel(bootstrap)}</span>
            </span>
          </div>
          <div className="wg-foot-links">
            <Link className="wg-foot-link" to="/password/change/">
              <KeyRound size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>Account</span>
            </Link>
            <form method="post" action={bootstrap.logout}>
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <button className="wg-foot-link" type="submit">Sign out</button>
            </form>
            <span className="wg-version">v{bootstrap.version}</span>
          </div>
        </div>
      </aside>

      <button
        type="button"
        className="wg-backdrop"
        data-open={navigationOpen}
        aria-label="Close navigation"
        tabIndex={navigationOpen ? 0 : -1}
        onClick={onCloseNavigation}
      />

      <div className="wg-main">
        <header className="wg-topbar">
          <div className="wg-topbar-left">
            <button
              ref={burger}
              type="button"
              className="wg-icon-button wg-burger"
              aria-label="Toggle navigation"
              aria-expanded={navigationOpen}
              aria-controls="bumblecd-navigation"
              onClick={onToggleNavigation}
            >
              {navigationOpen
                ? <X size={16} strokeWidth={1.75} aria-hidden="true" />
                : <Menu size={16} strokeWidth={1.75} aria-hidden="true" />}
            </button>
            <Breadcrumbs items={breadcrumbs} />
          </div>
          <div className="wg-topbar-right">
            {bootstrap.staff && (
              <div className="wg-topbar-quick">
                <Link className="wg-topbar-cmd" to="/apps/projects/new/" title="New project">
                  <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>Project</span>
                </Link>
                <Link className="wg-topbar-cmd" to="/servers/add/" title="Add server">
                  <Server size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>Server</span>
                </Link>
              </div>
            )}
            <button
              type="button"
              className="wg-icon-button wg-topbar-jump"
              aria-label="Open command palette"
              title="Quick jump (Ctrl+K)"
              onClick={() => setPaletteOpen(true)}
            >
              <Command size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <span className="wg-context-pill">
              <span className="wg-status-dot" aria-hidden="true" />
              Docker Swarm
            </span>
            <button
              type="button"
              className="wg-icon-button"
              aria-label={scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={onToggleScheme}
            >
              {scheme === 'dark'
                ? <Sun size={15} strokeWidth={1.75} aria-hidden="true" />
                : <Moon size={15} strokeWidth={1.75} aria-hidden="true" />}
            </button>
            <Link className="wg-topbar-avatar" to="/password/change/" aria-label={`Account settings for ${bootstrap.username}`}>
              {initials}
            </Link>
          </div>
        </header>

        {tabs.length > 0 && (
          <div className="wg-subbar">
            <div className="wg-subbar-inner">
              <ResourceTabs items={tabs} />
            </div>
          </div>
        )}

        <main id="main-content" className="wg-content" tabIndex={-1}>
          <div className="wg-page">
            {messages.length > 0 && (
              <div className="wg-alerts">
                {messages.map((message, index) => (
                  <div
                    key={index}
                    role={message.level === 'error' ? 'alert' : 'status'}
                    className="wg-toast"
                    data-tone={message.level}
                  >
                    {message.text}
                  </div>
                ))}
              </div>
            )}
            {children}
          </div>
        </main>
      </div>

      <CommandPalette
        opened={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        bootstrap={bootstrap}
        scheme={scheme}
        onToggleScheme={onToggleScheme}
      />
    </div>
  );
}
