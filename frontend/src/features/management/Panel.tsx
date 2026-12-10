import { Fragment, useEffect, useState } from 'react';
import { Check, Copy, SearchX } from 'lucide-react';
import { z } from 'zod';

import type { Bootstrap } from '@/lib/api/contracts';
import { useUnsavedChanges } from '@/lib/hooks';
import {
  ConfirmDialog, EmptyState, ErrorState, FilterChips, FormActions, FormSection, LoadingState,
  MissingState, PageHeader, PaginationControls, ResourceRow, SearchField, Section, StatusBadge,
  StickyActionBar, UnavailableState, WaggleAlert, WaggleButton, WaggleCard, WaggleCheckbox,
  WaggleGroup, WaggleNativeSelect, WagglePasswordInput, WaggleStack, WaggleText, WaggleTextarea,
  WaggleTextInput,
} from '@/ui';

const inputValue = z.union([z.string(), z.array(z.string()), z.boolean()]);
const choice = z.object({ value: z.string(), label: z.string() });
const field = z.object({
  name: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'textarea', 'password', 'checkbox', 'number', 'select', 'multiple']),
  value: inputValue,
  choices: z.array(choice),
  required: z.boolean(),
  disabled: z.boolean(),
  help: z.string(),
  errors: z.array(z.string()),
});
const action = z.object({
  label: z.string(),
  fields: z.record(z.string(), z.string()),
  endpoint: z.string().optional(),
});
const panelSchema = z.object({
  title: z.string(),
  sections: z.array(z.object({
    fields: z.array(field),
    groups: z.array(z.object({ title: z.string(), names: z.array(z.string()) })).optional(),
    errors: z.array(z.string()),
    submit: z.string(),
    fixed: z.record(z.string(), z.string()),
  })),
  rows: z.array(z.object({
    title: z.string(),
    detail: z.string().optional(),
    href: z.string().optional(),
    actions: z.array(action).optional(),
  })),
  links: z.array(z.object({ label: z.string(), href: z.string() })),
  note: z.string().optional(),
  secret: z.string().optional(),
  action: action.nullish(),
  secondary_action: action.nullish(),
  delete_domain: z.boolean().optional(),
  page: z.number().optional(),
  pages: z.number().optional(),
  git_accounts: z.array(z.number()).optional(),
  mount_fields: z.array(field).optional(),
  mounts: z.array(z.array(field)).optional(),
});
type Panel = z.infer<typeof panelSchema>;
type Field = z.infer<typeof field>;
type Values = Record<string, string | string[]>;

const redirect = z.object({ url: z.string().startsWith('/').refine((value) => !value.startsWith('//')) });
const picker = z.object({ items: z.array(z.unknown()), next: z.string() });
const repository = z.object({ url: z.string(), name: z.string(), default_branch: z.string().optional() });

const MONO_FIELD_NAMES = new Set([
  'variables', 'inline_env', 'secret_names', 'private_key', 'public_key', 'image',
  'hostname', 'path_prefix', 'healthcheck', 'command', 'labels', 'domain',
]);

function panelEyebrow(base: string) {
  if (base.includes('audit')) return 'Operate / Audit';
  if (base.includes('team')) return 'Admin / Access';
  if (base.includes('upgrade')) return 'Admin / System';
  if (base.includes('keys')) return 'Operate / Credentials';
  if (base.includes('notifications')) return 'Operate / Activity';
  if (base.includes('domains')) return 'Service / Routing';
  if (base.includes('webhooks')) return 'Database / Automation';
  if (base.includes('delete')) return 'Service / Danger zone';
  if (base.includes('/new/') || base.includes('/databases/')) return 'Environment / Create';
  if (base.includes('/edit/')) return 'Service / Configuration';
  return 'Control plane';
}

function Control({ item, value, change }: {
  item: Field;
  value: z.infer<typeof inputValue>;
  change: (value: z.infer<typeof inputValue>) => void;
}) {
  const props = {
    label: item.label,
    required: item.required,
    disabled: item.disabled,
    description: item.help || undefined,
    error: item.errors[0],
  };
  const isMono = MONO_FIELD_NAMES.has(item.name) || item.name.endsWith('_path');
  const monoStyles = isMono ? { input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } } : undefined;
  const text = {
    ...props,
    value: String(value),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => change(event.currentTarget.value),
  };

  switch (item.kind) {
    case 'checkbox':
      return <WaggleCheckbox {...props} checked={value === true} onChange={(event) => change(event.currentTarget.checked)} />;
    case 'select':
      return <WaggleNativeSelect {...text} data={item.choices} />;
    case 'multiple':
      return (
        <WaggleStack gap={6}>
          <WaggleText size="sm" fw={600}>{item.label}</WaggleText>
          {item.choices.map((option) => (
            <WaggleCheckbox
              key={option.value}
              label={option.label}
              checked={Array.isArray(value) && value.includes(option.value)}
              disabled={item.disabled}
              onChange={(event) => {
                const current = Array.isArray(value) ? value : [];
                change(event.currentTarget.checked
                  ? [...current, option.value]
                  : current.filter((part) => part !== option.value));
              }}
            />
          ))}
          {item.help && <WaggleText size="xs" c="dimmed">{item.help}</WaggleText>}
          {item.errors[0] && <WaggleText size="xs" c="red">{item.errors[0]}</WaggleText>}
        </WaggleStack>
      );
    case 'textarea':
      return <WaggleTextarea {...text} autosize minRows={3} autoComplete="off" spellCheck={false} styles={monoStyles} />;
    case 'password':
      return <WagglePasswordInput {...text} autoComplete="new-password" />;
    default:
      return <WaggleTextInput {...text} type={item.kind} styles={monoStyles} />;
  }
}

function RepoPicker({ account, currentRepo, update }: {
  account: string; currentRepo: string; update: (name: string, value: string) => void;
}) {
  const [repos, setRepos] = useState<z.infer<typeof repository>[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [repoCursor, setRepoCursor] = useState('');
  const [repoRequest, setRepoRequest] = useState({ cursor: '' });
  const [repoBusy, setRepoBusy] = useState(true);
  const [repoProblem, setRepoProblem] = useState(false);
  const [branchCursor, setBranchCursor] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ cursor: repoRequest.cursor });
    fetch('/apps/connections/' + account + '/git/repositories/?' + query, {
      credentials: 'same-origin', signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Repository request failed.');
        const page = picker.parse(await response.json());
        const items = z.array(repository).parse(page.items);
        if (controller.signal.aborted) return;
        setRepos((current) => repoRequest.cursor ? [...current, ...items] : items);
        setRepoCursor(page.next);
      })
      .catch(() => { if (!controller.signal.aborted) setRepoProblem(true); })
      .finally(() => { if (!controller.signal.aborted) setRepoBusy(false); });
    return () => controller.abort();
  }, [account, repoRequest]);

  function requestRepositories(cursor: string) {
    setRepoBusy(true);
    setRepoProblem(false);
    setRepoRequest({ cursor });
  }

  async function loadBranches(cursor: string) {
    if (busy) return;
    setProblem('');
    setBusy(true);
    try {
      const query = new URLSearchParams({ cursor, repository: currentRepo });
      const response = await fetch('/apps/connections/' + account + '/git/branches/?' + query, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not load branches.');
      const page = picker.parse(await response.json());
      const items = z.array(z.string()).parse(page.items);
      setBranches((current) => (cursor ? [...current, ...items] : items));
      setBranchCursor(page.next);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Unable to load Git provider data.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <WaggleCard>
      <WaggleStack gap="sm">
        {repoBusy && <WaggleText size="sm" role="status">Loading repositories…</WaggleText>}
        {repoProblem && <WaggleAlert color="red">Could not load repositories for this connection.</WaggleAlert>}
        {!repoBusy && !repoProblem && repos.length === 0 && (
          <WaggleText size="sm" role="status">No repositories are available to this connection.</WaggleText>
        )}
        {problem && <WaggleAlert color="red">{problem}</WaggleAlert>}
        {repos.length > 0 && (
          <WaggleNativeSelect
            label="Choose repository"
            value={currentRepo}
            data={[
              { value: '', label: 'Select repository' },
              ...repos.map((repo) => ({ value: repo.url, label: repo.name })),
            ]}
            onChange={(event) => {
              const url = event.currentTarget.value;
              update('repository', url);
              update('git_branch', repos.find((item) => item.url === url)?.default_branch ?? '');
              update('revision', '');
              setBranchCursor('');
              setBranches([]);
            }}
          />
        )}
        <WaggleGroup>
          {(repoProblem || repoCursor) && (
            <WaggleButton variant="default" size="xs" disabled={repoBusy}
              onClick={() => requestRepositories(repoProblem ? repoRequest.cursor : repoCursor)}>
              {repoProblem ? 'Retry repositories' : 'Load more repositories'}
            </WaggleButton>
          )}
          {currentRepo && (
            <WaggleButton variant="default" size="xs" disabled={busy} onClick={() => void loadBranches(branchCursor)}>
              {branchCursor ? 'Load more branches' : 'Find branches'}
            </WaggleButton>
          )}
        </WaggleGroup>
        {branches.length > 0 && (
          <WaggleNativeSelect
            label="Choose branch"
            defaultValue=""
            data={['', ...branches]}
            onChange={(event) => { update('git_branch', event.currentTarget.value); update('revision', ''); }}
          />
        )}
      </WaggleStack>
    </WaggleCard>
  );
}

function PanelSection({ section, accounts, submit, busy, mountFields, initialMounts, destructive }: {
  section: Panel['sections'][number];
  accounts: number[];
  submit: (values: Values) => void;
  busy: boolean;
  mountFields?: Field[];
  initialMounts?: Field[][];
  destructive?: boolean;
}) {
  const [values, setValues] = useState<Record<string, z.infer<typeof inputValue>>>({});
  const [mounts, setMounts] = useState(() => (initialMounts ?? []).map((items, key) => ({ key, items })));
  const [nextMount, setNextMount] = useState(mounts.length);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);

  const account = String(values.connection ?? section.fields.find((item) => item.name === 'connection')?.value ?? '');
  const repo = String(values.repository ?? section.fields.find((item) => item.name === 'repository')?.value ?? '');
  const longForm = section.fields.length >= 6 || !!mountFields;
  const groups = section.groups ?? [];
  const groupedNames = new Set(groups.flatMap((group) => group.names));

  function update(name: string, value: z.infer<typeof inputValue>) {
    setDirty(true);
    setValues((current) => ({ ...current, [name]: value }));
  }

  function renderField(item: Field) {
    return (
      <Control
        key={item.name}
        item={item}
        value={values[item.name] ?? item.value}
        change={(value) => update(item.name, value)}
      />
    );
  }

  function visibleMountFields(items: Field[]) {
    const typeField = items.find((item) => item.name.endsWith('-type'));
    const type = typeField && (values[typeField.name] ?? typeField.value);
    const typeFields = type === 'bind' ? ['source'] : type === 'tmpfs' ? ['size_mb'] : ['name', 'driver'];
    const visibleFields = ['type', 'target', 'read_only', ...typeFields];
    return items.filter((item) => visibleFields.includes(item.name.split('-').at(-1) ?? ''));
  }

  return (
    <FormSection title={groups.length ? 'Service configuration' : section.submit}>
      <form
        className={longForm ? 'wg-form wg-form-wide' : 'wg-form'}
        onChange={() => setDirty(true)}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const data: Values = { ...section.fixed };
          for (const item of section.fields) {
            if (item.disabled) continue;
            const value = values[item.name] ?? item.value;
            if (value === false) continue;
            data[item.name] = value === true ? 'on' : value;
          }
          if (mountFields) {
            data['mounts-TOTAL_FORMS'] = String(mounts.length);
            data['mounts-INITIAL_FORMS'] = '0';
            mounts.forEach(({ items }, index) => visibleMountFields(items).forEach((item) => {
              const value = values[item.name] ?? item.value;
              if (!item.disabled && value !== false) {
                data[item.name.replace(/^mounts-\d+-/, 'mounts-' + index + '-')] = value === true ? 'on' : value;
              }
            }));
          }
          setDirty(false);
          submit(data);
        }}
      >
        <WaggleStack gap="md">
          {section.errors.map((message) => <WaggleAlert key={message} color="red">{message}</WaggleAlert>)}
          {section.fields.filter((item) => !groupedNames.has(item.name)).map((item) => (
            <Fragment key={item.name}>
              {renderField(item)}
              {item.name === 'connection' && accounts.includes(Number(account)) && (
                <RepoPicker key={account} account={account} currentRepo={repo} update={update} />
              )}
            </Fragment>
          ))}
          {groups.map(({ title, names }) => (
            <FormSection key={title} title={title}>
              <WaggleStack gap="sm">
                {section.fields.filter((item) => names.includes(item.name)).map(renderField)}
              </WaggleStack>
            </FormSection>
          ))}
          {mountFields && (
            <FormSection title="Volumes" description="Mount a named volume, a host path, or temporary memory.">
              <WaggleStack gap="sm">
                <WaggleGroup justify="space-between" align="center">
                  <WaggleButton
                    variant="default"
                    size="xs"
                    disabled={mounts.length >= 16}
                    onClick={() => {
                      setDirty(true);
                      setMounts((current) => [...current, {
                        key: nextMount,
                        items: mountFields
                          .filter((item) => !item.name.endsWith('-DELETE'))
                          .map((item) => ({ ...item, name: item.name.replace('__prefix__', String(nextMount)) })),
                      }]);
                      setNextMount((current) => current + 1);
                    }}
                  >
                    Add mount
                  </WaggleButton>
                </WaggleGroup>
                {mounts.map(({ key, items }, index) => (
                  <WaggleCard key={key}>
                    <WaggleStack gap="sm">
                      {visibleMountFields(items).map((item) => {
                        const errors = initialMounts?.[index]?.find((submitted) =>
                          submitted.name.replace(/^mounts-\d+-/, '') === item.name.replace(/^mounts-\d+-/, '')
                        )?.errors;
                        return renderField({ ...item, errors: errors ?? item.errors });
                      })}
                      <div>
                        <WaggleButton
                          variant="default"
                          size="xs"
                          onClick={() => {
                            setDirty(true);
                            setMounts((current) => current.filter((part) => part.key !== key));
                          }}
                        >
                          Remove mount
                        </WaggleButton>
                      </div>
                    </WaggleStack>
                  </WaggleCard>
                ))}
              </WaggleStack>
            </FormSection>
          )}
          {longForm && dirty ? (
            <StickyActionBar dirty={dirty} hint="Unsaved form changes">
              <WaggleButton type="submit" color={destructive ? 'red' : undefined} loading={busy} disabled={busy}>
                {section.submit}
              </WaggleButton>
            </StickyActionBar>
          ) : (
            <FormActions>
              <WaggleButton type="submit" color={destructive ? 'red' : undefined} loading={busy} disabled={busy}>
                {section.submit}
              </WaggleButton>
            </FormActions>
          )}
        </WaggleStack>
      </form>
    </FormSection>
  );
}

function SecretBox({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Clipboard unavailable. */
    }
  }

  return (
    <WaggleAlert color="yellow" title="One-time credential">
      <WaggleStack gap="xs">
        <WaggleText size="xs">Store this value now. Waggle will not display it again after you leave this page.</WaggleText>
        <WaggleGroup align="end" wrap="wrap">
          <div style={{ flex: '1 1 260px' }}>
            <WaggleTextInput
              label="Copy this credential now"
              value={value}
              readOnly
              autoComplete="off"
              styles={{ input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } }}
            />
          </div>
          <WaggleButton
            variant="default"
            size="sm"
            leftSection={copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
            onClick={() => void copy()}
          >
            {copied ? 'Copied' : 'Copy'}
          </WaggleButton>
        </WaggleGroup>
      </WaggleStack>
    </WaggleAlert>
  );
}

type AuditCategory = 'all' | 'deploy' | 'service' | 'team' | 'server';

export function ManagementPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = bootstrap.panelPath ?? '';
  const [data, setData] = useState<Panel>();
  const [problem, setProblem] = useState('');
  const [statusCode, setStatusCode] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ label: string; fields: Values; endpoint?: string }>();
  const [filter, setFilter] = useState('');
  const [auditCat, setAuditCat] = useState<AuditCategory>('all');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/ui/v1/' + base + window.location.search, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          setStatusCode(response.status);
          throw new Error('This management page is unavailable.');
        }
        setStatusCode(response.status);
        setData(panelSchema.parse(await response.json()));
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) {
          setProblem(caught instanceof Error ? caught.message : 'Could not load page.');
        }
      });
    return () => controller.abort();
  }, [base]);

  async function save(fields: Values, endpoint?: string) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const path = endpoint ? 'panels/' + endpoint : base + window.location.search;
      const response = await fetch('/api/ui/v1/' + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': bootstrap.csrf },
        body: JSON.stringify(fields),
      });
      const json: unknown = await response.json();
      const next = redirect.safeParse(json);
      if (response.ok && next.success) {
        if (next.data.url === window.location.pathname) window.location.reload();
        else window.location.assign(next.data.url);
        return;
      }
      const panel = panelSchema.safeParse(json);
      if (panel.success) {
        setData(panel.data);
        return;
      }
      throw new Error('Could not save this change.');
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not save this change.');
    } finally {
      setBusy(false);
    }
  }

  function isDestructiveAction(label: string) {
    return /delete|remove|revoke|disable/i.test(label);
  }

  function actionButton(item: z.infer<typeof action>) {
    const danger = isDestructiveAction(item.label);
    return (
      <WaggleButton
        key={item.label}
        disabled={busy}
        variant="default"
        size="xs"
        color={danger ? 'red' : undefined}
        onClick={() => setPending(item)}
      >
        {item.label}
      </WaggleButton>
    );
  }

  const isAudit = base.startsWith('panels/audit');
  const isTeam = base.startsWith('panels/team');
  const isDelete = base.endsWith('/delete/');
  const needle = filter.trim().toLowerCase();

  const visibleRows = (data?.rows ?? []).filter((row) => {
    if (isAudit && auditCat !== 'all' && !row.title.toLowerCase().includes(auditCat)) return false;
    if (!needle) return true;
    return row.title.toLowerCase().includes(needle) || (row.detail ?? '').toLowerCase().includes(needle);
  });
  const showFilter = (data?.rows.length ?? 0) > 6 || isAudit;

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow={panelEyebrow(base)}
        title={data?.title ?? 'Management'}
        actions={data?.links.length ? (
          <WaggleGroup>
            {data.links.slice(0, 3).map((item) => (
              <WaggleButton key={item.href} component="a" href={item.href} variant="default">{item.label}</WaggleButton>
            ))}
          </WaggleGroup>
        ) : undefined}
      />

      {problem && !data && (
        statusCode === 404
          ? <MissingState />
          : statusCode === 403
            ? <UnavailableState />
            : <ErrorState title="This management page could not load" description={problem} onRetry={() => window.location.reload()} />
      )}
      {problem && data && <WaggleAlert color="red">{problem}</WaggleAlert>}
      {!data && !problem && <LoadingState label="Loading management page" rows={3} />}

      {data?.note && (
        <WaggleAlert color={isDelete ? 'red' : 'blue'}>
          {data.note}
        </WaggleAlert>
      )}
      {data?.secret && <SecretBox value={data.secret} />}

      {(data?.action || data?.secondary_action) && (
        <WaggleGroup>
          {data?.action && actionButton(data.action)}
          {data?.secondary_action && actionButton(data.secondary_action)}
        </WaggleGroup>
      )}

      {data && data.rows.length === 0 && data.sections.length === 0 && !data.note && !data.secret && (
        <EmptyState
          title="Nothing here yet"
          description={data.links.length ? 'Use the action above to create the first entry.' : 'There is nothing to show here yet.'}
        />
      )}

      {data?.sections.map((section) => (
        <PanelSection
          key={section.submit}
          section={section}
          accounts={data.git_accounts ?? []}
          mountFields={data.mount_fields}
          initialMounts={data.mounts}
          destructive={isDelete}
          submit={(fields) => void save(fields)}
          busy={busy}
        />
      ))}

      {data?.delete_domain && (
        <section className="wg-card wg-card--danger">
          <h2 className="wg-card-title">Danger zone</h2>
          <WaggleText size="sm" c="dimmed">Deleting this domain removes its edge proxy route on the next reconciliation.</WaggleText>
          <div>{actionButton({ label: 'Delete domain', fields: { action: 'delete' } })}</div>
        </section>
      )}

      {data && data.rows.length > 0 && (
        <Section title={isTeam ? 'Team roster' : data.sections.length > 0 ? 'Entries' : undefined}>
          {showFilter && (
            <div className="wg-toolbar">
              <SearchField value={filter} onChange={setFilter} label="Filter entries" placeholder="Filter by action, actor, or target…" />
              {isAudit && (
                <FilterChips
                  label="Audit category"
                  value={auditCat}
                  onChange={setAuditCat}
                  options={[
                    { value: 'all', label: 'All', count: data.rows.length },
                    { value: 'deploy', label: 'Deploys' },
                    { value: 'service', label: 'Services' },
                    { value: 'team', label: 'Team' },
                    { value: 'server', label: 'Servers' },
                  ]}
                />
              )}
              <span className="wg-spacer" />
              <span className="wg-count">{visibleRows.length} of {data.rows.length} shown</span>
            </div>
          )}

          {visibleRows.length === 0 ? (
            <EmptyState
              icon={<SearchX size={20} strokeWidth={1.75} />}
              title="No matching entries"
              description="No entries match the current filter."
              actions={
                <WaggleButton variant="default" onClick={() => { setFilter(''); setAuditCat('all'); }}>
                  Clear filter
                </WaggleButton>
              }
            />
          ) : isAudit ? (
            <div className="wg-table-wrap">
              <table className="wg-table" data-sticky="true">
                <thead>
                  <tr>
                    <th scope="col">Timestamp</th>
                    <th scope="col">Action</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Target</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row, index) => {
                    const [timestamp = '', actor = 'System', ...rest] = (row.detail ?? '').split(' · ');
                    const target = rest.join(' · ') || '—';
                    return (
                      <tr key={index}>
                        <td><code className="wg-mono">{timestamp}</code></td>
                        <td><span className="wg-badge wg-mono">{row.title}</span></td>
                        <td>{actor}</td>
                        <td>{target}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : isTeam ? (
            <div className="wg-table-wrap">
              <table className="wg-table">
                <thead>
                  <tr>
                    <th scope="col">Member</th>
                    <th scope="col">Role</th>
                    <th scope="col" className="wg-numeric"><span className="wg-visually-hidden">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row, index) => (
                    <tr key={index}>
                      <td><span className="wg-list-title">{row.title}</span></td>
                      <td><StatusBadge state={row.detail === 'Owner' ? 'ready' : 'active'} label={row.detail} /></td>
                      <td className="wg-numeric">
                        {row.actions && <WaggleGroup gap="xs" justify="flex-end">{row.actions.map(actionButton)}</WaggleGroup>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="wg-rows-panel">
              {visibleRows.map((row, index) => (
                <ResourceRow
                  key={index}
                  title={row.title}
                  href={row.href}
                  detail={row.detail}
                  trailing={row.actions && <WaggleGroup gap="xs">{row.actions.map(actionButton)}</WaggleGroup>}
                />
              ))}
            </div>
          )}
        </Section>
      )}

      {!!data?.pages && data.pages > 1 && (
        <PaginationControls
          page={data.page ?? 1}
          pages={data.pages}
          buildHref={(nextPage) => '?page=' + nextPage}
        />
      )}

      {pending && (
        <ConfirmDialog
          opened
          onClose={() => setPending(undefined)}
          onConfirm={() => {
            void save(pending.fields, pending.endpoint);
            setPending(undefined);
          }}
          tone={isDestructiveAction(pending.label) ? 'danger' : 'brand'}
          title={pending.label}
          description={
            <span>
              Run <strong>{pending.label}</strong> on <strong>{data?.title ?? 'this resource'}</strong>?
              {isDestructiveAction(pending.label)
                ? ' Affected configuration or access will be removed immediately.'
                : ' Confirm that this change is intended.'}
            </span>
          }
          confirmLabel={pending.label}
          busy={busy}
        />
      )}
    </WaggleStack>
  );
}
