import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUnsavedChanges } from '@/lib/hooks';
import {
  ConfirmDialog, EmptyState, ErrorState, FormActions, LoadingState, PageHeader, ResourceRow,
  WaggleAlert, WaggleAnchor, WaggleButton, WaggleCard, WaggleCheckbox, WaggleGroup,
  WaggleNativeSelect, WagglePasswordInput, WaggleStack, WaggleText, WaggleTextarea, WaggleTextInput,
} from '@/ui';

const inputValue = z.union([z.string(), z.array(z.string()), z.boolean()]);
const choice = z.object({ value: z.string(), label: z.string() });
const field = z.object({
  name: z.string(), label: z.string(), kind: z.enum(['text', 'textarea', 'password', 'checkbox', 'number', 'select', 'multiple']),
  value: inputValue, choices: z.array(choice), required: z.boolean(), disabled: z.boolean(),
  help: z.string(), errors: z.array(z.string()),
});
const action = z.object({ label: z.string(), fields: z.record(z.string(), z.string()), endpoint: z.string().optional() });
const panelSchema = z.object({
  title: z.string(),
  sections: z.array(z.object({
    fields: z.array(field), errors: z.array(z.string()), submit: z.string(), fixed: z.record(z.string(), z.string()),
  })),
  rows: z.array(z.object({
    title: z.string(), detail: z.string().optional(), href: z.string().optional(), actions: z.array(action).optional(),
  })),
  links: z.array(z.object({ label: z.string(), href: z.string() })),
  note: z.string().optional(), secret: z.string().optional(),
  action: action.nullish(), secondary_action: action.nullish(), delete_domain: z.boolean().optional(),
  page: z.number().optional(), pages: z.number().optional(), git_accounts: z.array(z.number()).optional(),
  mount_fields: z.array(field).optional(), mounts: z.array(z.array(field)).optional(),
});
type Panel = z.infer<typeof panelSchema>;
type Field = z.infer<typeof field>;
type Values = Record<string, string | string[]>;

const redirect = z.object({ url: z.string().startsWith('/').refine((value) => !value.startsWith('//')) });
const picker = z.object({ items: z.array(z.unknown()), next: z.string() });
const repository = z.object({ url: z.string(), name: z.string(), default_branch: z.string().optional() });

function Control({ item, value, change }: { item: Field; value: z.infer<typeof inputValue>; change: (value: z.infer<typeof inputValue>) => void }) {
  const props = { label: item.label, required: item.required, disabled: item.disabled,
    description: item.help || undefined, error: item.errors[0] };
  const text = { ...props, value: String(value), onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => change(event.currentTarget.value) };
  switch (item.kind) {
    case 'checkbox':
      return <WaggleCheckbox {...props} checked={value === true} onChange={(event) => change(event.currentTarget.checked)} />;
    case 'select':
      return <WaggleNativeSelect {...text} data={item.choices} />;
    case 'multiple':
      return (
        <WaggleStack gap={4}>
          <WaggleText size="sm" fw={650}>{item.label}</WaggleText>
          {item.choices.map((option) => (
            <WaggleCheckbox key={option.value} label={option.label} checked={Array.isArray(value) && value.includes(option.value)}
              disabled={item.disabled} onChange={(event) => {
                const current = Array.isArray(value) ? value : [];
                change(event.currentTarget.checked ? [...current, option.value] : current.filter((part) => part !== option.value));
              }} />
          ))}
          {item.help && <WaggleText size="sm">{item.help}</WaggleText>}
          {item.errors[0] && <WaggleText size="sm" c="red">{item.errors[0]}</WaggleText>}
        </WaggleStack>
      );
    case 'textarea': return <WaggleTextarea {...text} autosize minRows={3} autoComplete="off" />;
    case 'password': return <WagglePasswordInput {...text} autoComplete="new-password" />;
    default: return <WaggleTextInput {...text} type={item.kind} />;
  }
}

function RepoPicker({ account, currentRepo, update }: {
  account: string; currentRepo: string; update: (name: string, value: string) => void;
}) {
  const [repos, setRepos] = useState<z.infer<typeof repository>[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [repoCursor, setRepoCursor] = useState('');
  const [branchCursor, setBranchCursor] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function load(kind: 'repositories' | 'branches', cursor: string) {
    setProblem('');
    setBusy(true);
    try {
      const query = new URLSearchParams({ cursor });
      if (kind === 'branches') query.set('repository', currentRepo);
      const response = await fetch('/apps/connections/' + account + '/git/' + kind + '/?' + query, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not load ' + kind + '.');
      const page = picker.parse(await response.json());
      if (kind === 'repositories') {
        const items = z.array(repository).parse(page.items);
        setRepos((current) => cursor ? [...current, ...items] : items);
        setRepoCursor(page.next);
      } else {
        const items = z.array(z.string()).parse(page.items);
        setBranches((current) => cursor ? [...current, ...items] : items);
        setBranchCursor(page.next);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Unable to load Git provider data.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <WaggleStack>
      {problem && <WaggleAlert color="red">{problem}</WaggleAlert>}
      <WaggleGroup>
        <WaggleButton variant="default" disabled={busy} onClick={() => void load('repositories', repoCursor)}>Find repositories</WaggleButton>
        <WaggleButton variant="default" disabled={busy || !currentRepo} onClick={() => void load('branches', branchCursor)}>Find branches</WaggleButton>
      </WaggleGroup>
      {repos.length > 0 && (
        <WaggleNativeSelect label="Choose repository" value={currentRepo} data={[
          { value: '', label: 'Select repository' }, ...repos.map((repo) => ({ value: repo.url, label: repo.name })),
        ]} onChange={(event) => {
          const url = event.currentTarget.value;
          update('repository', url);
          update('git_branch', repos.find((item) => item.url === url)?.default_branch ?? '');
          update('revision', '');
          setBranchCursor('');
          setBranches([]);
        }} />
      )}
      {branches.length > 0 && (
        <WaggleNativeSelect label="Choose branch" defaultValue="" data={['', ...branches]}
          onChange={(event) => { update('git_branch', event.currentTarget.value); update('revision', ''); }} />
      )}
    </WaggleStack>
  );
}

function Section({ section, accounts, submit, busy, mountFields, initialMounts }: {
  section: Panel['sections'][number]; accounts: number[]; submit: (values: Values) => void; busy: boolean;
  mountFields?: Field[]; initialMounts?: Field[][];
}) {
  const [values, setValues] = useState<Record<string, z.infer<typeof inputValue>>>({});
  const [mounts, setMounts] = useState(() => (initialMounts ?? []).map((items, key) => ({ key, items })));
  const [nextMount, setNextMount] = useState(mounts.length);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const account = String(values.connection ?? section.fields.find((item) => item.name === 'connection')?.value ?? '');
  const repo = String(values.repository ?? section.fields.find((item) => item.name === 'repository')?.value ?? '');
  function update(name: string, value: z.infer<typeof inputValue>) {
    setValues((current) => ({ ...current, [name]: value }));
  }
  return (
    <WaggleCard withBorder>
      <form onChange={() => setDirty(true)} onSubmit={(event) => {
        event.preventDefault();
        const data: Values = { ...section.fixed };        for (const item of section.fields) {
          if (item.disabled) continue;
          const value = values[item.name] ?? item.value;
          if (value === false) continue;
          data[item.name] = value === true ? 'on' : value;
        }
        if (mountFields) {
          data['mounts-TOTAL_FORMS'] = String(mounts.length);
          data['mounts-INITIAL_FORMS'] = '0';
          mounts.forEach(({ items }, index) => items.forEach((item) => {
            const value = values[item.name] ?? item.value;
            if (!item.disabled && value !== false) {
              data[item.name.replace(/^mounts-\d+-/, 'mounts-' + index + '-')] = value === true ? 'on' : value;
            }
          }));
        }
        setDirty(false);
        submit(data);
      }}>
        <WaggleStack>
          {section.errors.map((message) => <WaggleAlert key={message} color="red">{message}</WaggleAlert>)}
          {section.fields.map((item) => (
            <Control key={item.name} item={item} value={values[item.name] ?? item.value} change={(value) => update(item.name, value)} />
          ))}
          {accounts.includes(Number(account)) && (
            <RepoPicker key={account} account={account} currentRepo={repo} update={update} />
          )}
          {mountFields && (
            <>
              <WaggleText fw={650}>Persistent storage</WaggleText>
              {mounts.map(({ key, items }) => (
                <WaggleCard key={key} withBorder>
                  <WaggleStack>
                    {items.map((item) => (
                      <Control key={item.name} item={item} value={values[item.name] ?? item.value}
                        change={(value) => update(item.name, value)} />
                    ))}
                    <WaggleButton variant="default" onClick={() => setMounts((current) => current.filter((part) => part.key !== key))}>
                      Remove mount
                    </WaggleButton>
                  </WaggleStack>
                </WaggleCard>
              ))}
              <FormActions>
                <WaggleButton variant="default" disabled={mounts.length >= 16} onClick={() => {
                  setMounts((current) => [...current, { key: nextMount, items: mountFields
                    .filter((item) => !item.name.endsWith('-DELETE'))
                    .map((item) => ({ ...item, name: item.name.replace('__prefix__', String(nextMount)) })) }]);
                  setNextMount((current) => current + 1);
                }}>Add mount</WaggleButton>
              </FormActions>
            </>
          )}
          <FormActions>
            <WaggleButton type="submit" loading={busy}>{section.submit}</WaggleButton>
          </FormActions>
        </WaggleStack>
      </form>
    </WaggleCard>
  );
}

export function ManagementPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = bootstrap.panelPath ?? '';
  const [data, setData] = useState<Panel>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ label: string; fields: Values; endpoint?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/ui/v1/' + base + window.location.search, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error('This management page is unavailable.');
      setData(panelSchema.parse(await response.json()));
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setProblem(caught instanceof Error ? caught.message : 'Could not load page.');
    });
    return () => controller.abort();
  }, [base]);

  async function save(fields: Values, endpoint?: string) {
    setBusy(true);
    setProblem('');
    try {
      const path = endpoint ? 'panels/' + endpoint : base + window.location.search;
      const response = await fetch('/api/ui/v1/' + path, {
        method: 'POST', credentials: 'same-origin',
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

  function actionButton(item: z.infer<typeof action>) {
    return <WaggleButton key={item.label} disabled={busy} variant="default" onClick={() => setPending(item)}>{item.label}</WaggleButton>;
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader title={data?.title ?? 'Management'} actions={data?.links.length ? (
        <WaggleGroup>
          {data.links.map((item) => (
            <WaggleButton key={item.href} component="a" href={item.href} variant="default">{item.label}</WaggleButton>
          ))}
        </WaggleGroup>
      ) : undefined} />
      {problem && !data && (
        <ErrorState title="This management page could not load" description={problem}
          onRetry={() => window.location.reload()} />
      )}
      {problem && data && <WaggleAlert color="red">{problem}</WaggleAlert>}
      {!data && !problem && <LoadingState label="Loading management page" rows={3} />}
      {data?.note && <WaggleText size="sm">{data.note}</WaggleText>}
      {data?.secret && <WaggleTextInput label="Copy this credential now" value={data.secret} readOnly autoComplete="off" />}
      {(data?.action || data?.secondary_action) && (
        <WaggleGroup>
          {data?.action && actionButton(data.action)}
          {data?.secondary_action && actionButton(data.secondary_action)}
        </WaggleGroup>
      )}
      {data && data.rows.length === 0 && data.sections.length === 0
        && !data.note && !data.secret && (
          <EmptyState title="Nothing here yet"
            description={data.links.length
              ? 'Use the action above to create the first one.'
              : 'There is nothing to show here yet.'} />
        )}
      {data?.sections.map((section) => (
        <Section key={section.submit} section={section} accounts={data.git_accounts ?? []} mountFields={data.mount_fields} initialMounts={data.mounts} submit={(fields) => void save(fields)} busy={busy} />
      ))}
      {data?.delete_domain && actionButton({ label: 'Delete domain', fields: { action: 'delete' } })}
      {data?.rows.map((row, index) => (
        <ResourceRow key={index} title={row.title} href={row.href} detail={row.detail}
          trailing={row.actions && <WaggleGroup>{row.actions.map(actionButton)}</WaggleGroup>} />
      ))}
      {!!data?.pages && data.pages > 1 && <WaggleGroup>
        {(data.page ?? 1) > 1 && <WaggleAnchor href={'?page=' + ((data.page ?? 1) - 1)}>Previous</WaggleAnchor>}
        <WaggleText size="sm">Page {data.page} of {data.pages}</WaggleText>
        {(data.page ?? 1) < data.pages && <WaggleAnchor href={'?page=' + ((data.page ?? 1) + 1)}>Next</WaggleAnchor>}
      </WaggleGroup>}
      {pending && (
        <ConfirmDialog opened onClose={() => setPending(undefined)}
          onConfirm={() => {
            void save(pending.fields, pending.endpoint);
            setPending(undefined);
          }}
          title={'Confirm ' + pending.label.toLowerCase()}
          description={<>This action runs <strong>{pending.label.toLowerCase()}</strong>. Review the resource and continue only if the change is intended.</>}
          confirmLabel={pending.label} busy={busy} />
      )}
    </WaggleStack>
  );
}
