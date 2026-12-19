import { ProbeEditor, probesSchema } from './ProbeEditor';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, Pencil, Plus, SearchX, Trash2 } from 'lucide-react';
import { z } from 'zod';

import type { Bootstrap } from '@/lib/api/contracts';
import { useUnsavedChanges } from '@/lib/hooks';
import {
  ConfirmDialog, EmptyState, ErrorState, FilterChips, FormActions, FormFieldGrid, FormSection, LoadingState,
  MissingState, PageHeader, PaginationControls, ResourceRow, SearchField, Section, StatusBadge,
  StickyActionBar, UnavailableState, BumbleCDAccordion, BumbleCDAlert, BumbleCDBox, BumbleCDButton, BumbleCDCard, BumbleCDCheckbox,
  BumbleCDGroup, BumbleCDModal, BumbleCDNativeSelect, BumbleCDPasswordInput, BumbleCDStack, BumbleCDText, BumbleCDTextarea,
  BumbleCDTextInput,
} from '@/ui';

import { GitSourceSelect, useGitSource } from './GitSourceSelect';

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
const teamPermission = z.object({ codename: z.string(), label: z.string(), description: z.string(), group: z.string() });
const teamRole = z.object({
  id: z.number(), name: z.string(), slug: z.string(), description: z.string(),
  permissions: z.array(z.string()), system: z.boolean(), members: z.number().optional(),
});
const teamMember = z.object({
  id: z.number(), username: z.string(), email: z.string(), active: z.boolean(), staff: z.boolean(),
  owner: z.boolean(), role_id: z.number().nullable(), role_name: z.string(),
  overrides: z.record(z.string(), z.boolean()), effective: z.array(z.string()),
});
const teamSchema = z.object({ permissions: z.array(teamPermission), roles: z.array(teamRole), members: z.array(teamMember) });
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
  note: z.string().nullish(),
  secret: z.string().optional(),
  action: action.nullish(),
  secondary_action: action.nullish(),
  delete_domain: z.boolean().optional(),
  page: z.number().optional(),
  pages: z.number().optional(),
  git_accounts: z.array(z.number()).optional(),
  mount_fields: z.array(field).optional(),
  mounts: z.array(z.array(field)).optional(),
  team: teamSchema.optional(),
});
type Panel = z.infer<typeof panelSchema>;
type Field = z.infer<typeof field>;
type Values = Record<string, string | string[]>;

const redirect = z.object({ url: z.string().startsWith('/').refine((value) => !value.startsWith('//')) });

const MONO_FIELD_NAMES = new Set([
  'variables', 'inline_env', 'private_key', 'public_key', 'image',
  'hostname', 'path_prefix', 'healthcheck', 'command', 'labels', 'domain',
]);

// Mantine controls with no text-input label still need to reserve the same
// label/description space as their neighbouring fields in the three-column
// service form. Keeping these values with the branded layout primitives makes
// the alignment intentional without introducing page-specific CSS selectors.
const CHECKBOX_FIELD_OFFSET = 39;

type NewVariable = {
  name: string;
  value: string;
  value_type: 'single' | 'multiline';
  interpolation: 'literal' | 'interpolate';
  buildtime: boolean;
  runtime: boolean;
};

const emptyNewVariable: NewVariable = {
  name: '', value: '', value_type: 'single', interpolation: 'interpolate', buildtime: true, runtime: true,
};

function parseNewVariables(text: string): NewVariable[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const separator = line.indexOf('=');
      if (separator < 1) return undefined;
      const name = line.slice(0, separator).trim();
      let value = line.slice(separator + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      return { ...emptyNewVariable, name, value };
    }).filter((item): item is NewVariable => item !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name));
}

function formatNewVariables(items: NewVariable[]) {
  return items.map((item) => `${item.name}=${/^[^\s#'"\\]*$/.test(item.value) ? item.value : JSON.stringify(item.value)}`).join('\n');
}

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
      return (
        <BumbleCDBox pt={item.name === 'container_init' ? 0 : { base: 0, sm: CHECKBOX_FIELD_OFFSET }} className="wg-field-min-width">
          <BumbleCDCheckbox {...props} checked={value === true} onChange={(event) => change(event.currentTarget.checked)} />
        </BumbleCDBox>
      );
    case 'select':
      return <BumbleCDNativeSelect {...text} data={item.choices} />;
    case 'multiple':
      return (
        <BumbleCDCheckbox.Group {...props} value={Array.isArray(value) ? value : []} onChange={change}>
          <BumbleCDGroup mt="xs" gap="md">
            {item.choices.map((option) => (
              <BumbleCDCheckbox key={option.value} value={option.value} label={option.label} />
            ))}
          </BumbleCDGroup>
        </BumbleCDCheckbox.Group>
      );
    case 'textarea':
      return <BumbleCDTextarea {...text} autosize minRows={3} autoComplete="off" spellCheck={false} styles={monoStyles} />;
    case 'password':
      return <BumbleCDPasswordInput {...text} autoComplete="new-password" />;
    default:
      return <BumbleCDTextInput {...text} type={item.kind} styles={monoStyles} />;
  }
}

function EnvironmentEditor({ value, change, changeMeta }: {
  value: string; change: (value: string) => void; changeMeta: (value: string) => void;
}) {
  const [items, setItems] = useState<NewVariable[]>(() => parseNewVariables(value));
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<NewVariable>(emptyNewVariable);
  const [formError, setFormError] = useState('');

  function updateItems(next: NewVariable[]) {
    setItems(next);
    change(formatNewVariables(next));
    changeMeta(JSON.stringify(next));
  }

  function openAdd() {
    setEditing(null); setDraft({ ...emptyNewVariable }); setFormError(''); setModalOpen(true);
  }

  function openEdit(index: number) {
    const item = items[index];
    if (!item) return;
    setEditing(index); setDraft({ ...item }); setFormError(''); setModalOpen(true);
  }

  function saveDraft() {
    const valueLines = draft.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const looksLikePasted = valueLines.length > 1 || (!draft.name.trim() && /^[A-Za-z_][A-Za-z0-9_]*=/.test(valueLines[0] ?? ''));
    const pastedText = draft.name.includes('=') ? draft.name
      : draft.value_type !== 'multiline' && looksLikePasted ? draft.value : '';
    const pasted = pastedText ? parseNewVariables(pastedText) : [{ ...draft, name: draft.name.trim() }];
    if (!pasted.length || pasted.some((item) => !item.name)) {
      setFormError('Enter a valid variable name and value.'); return;
    }
    const next = [...items];
    if (editing !== null) next.splice(editing, 1, pasted[0]!);
    else next.push(...pasted);
    if (new Set(next.map((item) => item.name)).size !== next.length) {
      setFormError('Each variable name must be unique.'); return;
    }
    updateItems(next); setModalOpen(false);
  }

  function pasteMultiple(event: React.ClipboardEvent<HTMLInputElement>) {
    const parsed = parseNewVariables(event.clipboardData.getData('text'));
    if (parsed.length < 2 || editing !== null) return;
    if (new Set([...items, ...parsed].map((item) => item.name)).size !== items.length + parsed.length) {
      setFormError('Each variable name must be unique.');
      event.preventDefault();
      return;
    }
    event.preventDefault();
    updateItems([...items, ...parsed]); setModalOpen(false);
  }

  return (
    <BumbleCDStack gap="sm">
      <BumbleCDGroup justify="space-between" align="center">
        <BumbleCDText size="sm">Add runtime and build variables as individual entries.</BumbleCDText>
        <BumbleCDButton variant="default" size="xs" leftSection={<Plus size={14} />} onClick={openAdd}>Add variable</BumbleCDButton>
      </BumbleCDGroup>
      {items.length === 0 ? <BumbleCDText size="sm">No environment variables configured.</BumbleCDText> : (
        <div className="wg-table-wrap">
          <table className="wg-table">
            <thead><tr><th>Key</th><th>Value</th><th>Scope</th><th aria-label="Actions" /></tr></thead>
            <tbody>{items.map((item, index) => (
              <tr key={item.name}>
                <td><code>{item.name}</code></td>
                <td><code>{item.value}</code></td>
                <td><BumbleCDText size="xs">{item.buildtime ? 'build' : ''}{item.buildtime && item.runtime ? ' · ' : ''}{item.runtime ? 'runtime' : ''}</BumbleCDText></td>
                <td><BumbleCDGroup gap="xs" justify="flex-end" wrap="nowrap">
                  <BumbleCDButton variant="default" size="xs" aria-label="Edit variable" onClick={() => openEdit(index)}><Pencil size={14} /></BumbleCDButton>
                  <BumbleCDButton variant="default" size="xs" color="red" aria-label="Delete variable" onClick={() => updateItems(items.filter((_, row) => row !== index))}><Trash2 size={14} /></BumbleCDButton>
                </BumbleCDGroup></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <BumbleCDModal size="lg" opened={modalOpen} onClose={() => setModalOpen(false)} title={editing === null ? 'New environment variable' : 'Edit environment variable'}>
        <BumbleCDStack gap="md">
          {formError && <BumbleCDAlert color="red">{formError}</BumbleCDAlert>}
          <BumbleCDTextInput label="Name" description="Unique variable name, such as APP_MODE." required value={draft.name} placeholder="APP_MODE" onPaste={pasteMultiple} onChange={(event) => { const name = event.currentTarget.value; setDraft((current) => ({ ...current, name })); }} />
          <BumbleCDTextInput label="Value" description="The value is encrypted before it is stored." required value={draft.value} placeholder="production" onPaste={pasteMultiple} onChange={(event) => { const value = event.currentTarget.value; setDraft((current) => ({ ...current, value })); }} />
          <div className="wg-grid wg-grid-2">
            <BumbleCDNativeSelect label="Value type" description="Use multiline for values that contain line breaks." value={draft.value_type} data={[{ value: 'single', label: 'Single line' }, { value: 'multiline', label: 'Multiline' }]} onChange={(event) => { const value_type = event.currentTarget.value as NewVariable['value_type']; setDraft((current) => ({ ...current, value_type })); }} />
            <BumbleCDNativeSelect label="Interpolation" description="Choose whether $VARIABLE references are expanded." value={draft.interpolation} data={[{ value: 'interpolate', label: 'Interpolate $VARIABLES' }, { value: 'literal', label: 'Literal value' }]} onChange={(event) => { const interpolation = event.currentTarget.value as NewVariable['interpolation']; setDraft((current) => ({ ...current, interpolation })); }} />
          </div>
          <div className="wg-grid wg-grid-2">
            <BumbleCDCheckbox label="Available during build" description="Expose this variable while the image is built." checked={draft.buildtime} onChange={(event) => { const buildtime = event.currentTarget.checked; setDraft((current) => ({ ...current, buildtime })); }} />
            <BumbleCDCheckbox label="Available in the container" description="Expose this variable at runtime." checked={draft.runtime} onChange={(event) => { const runtime = event.currentTarget.checked; setDraft((current) => ({ ...current, runtime })); }} />
          </div>
          <BumbleCDGroup justify="flex-end">
            <BumbleCDButton variant="default" onClick={() => setModalOpen(false)}>Cancel</BumbleCDButton>
            <BumbleCDButton onClick={saveDraft}>{editing === null ? 'Add variable' : 'Save variable'}</BumbleCDButton>
          </BumbleCDGroup>
        </BumbleCDStack>
      </BumbleCDModal>
    </BumbleCDStack>
  );
}

// Mantine uses each value in the IDs linking an accordion button to its panel.
function sectionId(title: string) {
  return title.toLowerCase().replaceAll(' ', '-');
}

function fullWidthField(item: Field) {
  return ['variables', 'submodule_connections', 'container_init', 'probes'].includes(item.name);
}

function ServiceSections({ section, initialMounts, renderField, children }: {
  section: Panel['sections'][number];
  initialMounts?: Field[][];
  renderField: (field: Field) => ReactNode;
  children?: ReactNode;
}) {
  const groups = section.groups ?? [];
  const [expanded, setExpanded] = useState<string[]>(() => groups[0] ? [sectionId(groups[0].title)] : []);
  const fields = new Map(section.fields.map((item) => [item.name, item]));

  useEffect(() => {
    const invalid = new Set(section.fields.filter((item) => item.errors.length).map((item) => item.name));
    const ids = section.groups?.filter((group) => group.names.some((name) => invalid.has(name)))
      .map((group) => sectionId(group.title)) ?? [];
    if (initialMounts?.some((row) => row.some((item) => item.errors.length))) ids.push('volumes');
    if (ids.length) setExpanded((current) => [...new Set([...current, ...ids])]);
  }, [section, initialMounts]);

  function panel(title: string, content: ReactNode) {
    const id = sectionId(title);
    return (
      <BumbleCDAccordion.Item
        key={id}
        value={id}
        bg="var(--wg-surface)"
        bd="1px solid var(--wg-border)"
        onInvalidCapture={(event) => {
          // Let the browser focus a required field even when its panel was closed.
          if (expanded.includes(id)) return;
          event.preventDefault();
          setExpanded((current) => current.includes(id) ? current : [...current, id]);
          const input = event.target as HTMLInputElement;
          if (input === input.form?.querySelector(':invalid')) {
            requestAnimationFrame(() => input.reportValidity());
          }
        }}
      >
        <BumbleCDAccordion.Control><span className="wg-card-title">{title}</span></BumbleCDAccordion.Control>
        <BumbleCDAccordion.Panel>{content}</BumbleCDAccordion.Panel>
      </BumbleCDAccordion.Item>
    );
  }

  return (
    <BumbleCDAccordion
      multiple order={2} variant="separated" radius="xl" keepMountedMode="display-none"
      value={expanded} onChange={setExpanded} transitionDuration={0}
    >
      {groups.map(({ title, names }) => {
        const items = names.map((name) => fields.get(name)).filter((item): item is Field => !!item);
        const grid = items.filter((item) => !fullWidthField(item));
        return panel(title, (
          <BumbleCDStack gap="md">
            {grid.length > 0 && (
              <FormFieldGrid cols={names.includes('repository') ? { base: 1, md: 3 } : undefined}>
                {grid.map(renderField)}
              </FormFieldGrid>
            )}
            {items.filter(fullWidthField).map(renderField)}
          </BumbleCDStack>
        ));
      })}
      {children && panel('Volumes', children)}
    </BumbleCDAccordion>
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
  const gitForm = section.fields.some((item) => item.name === 'repository');
  const providerFields = gitForm && (!account || accounts.includes(Number(account)));
  const git = useGitSource(providerFields ? account : '', repo);
  const longForm = section.fields.length >= 6 || !!mountFields;
  const formDisabled = section.fields.length > 0 && section.fields.every((item) => item.disabled);
  const grouped = !!section.groups?.length;

  function update(name: string, value: z.infer<typeof inputValue>) {
    setDirty(true);
    setValues((current) => ({ ...current, [name]: value }));
  }

  function fieldValue(item: Field): z.infer<typeof inputValue> {
    const current = values[item.name] ?? item.value;
    if (providerFields && item.name === 'git_branch') return current || git.defaultBranch;
    if (providerFields && item.name === 'revision' && !current) return 'HEAD';
    return current;
  }

  function renderField(item: Field) {
    if (item.name === 'probes') {
      const raw = String(fieldValue(item) || '{}');
      let decoded: unknown;
      try { decoded = JSON.parse(raw); } catch { decoded = null; }
      const parsed = probesSchema.safeParse(decoded);
      return (
        <BumbleCDStack key={item.name} gap="sm">
          {item.errors[0] && <BumbleCDText size="sm" c="red" role="alert">{item.errors[0]}</BumbleCDText>}
          <ProbeEditor value={parsed.data ?? {}} onChange={value => update('probes', JSON.stringify(value))} />
        </BumbleCDStack>
      );
    }
    if (item.name === 'variables') {
      return (
        <BumbleCDStack key={item.name} gap="sm">
          {item.errors[0] && <BumbleCDText size="sm" c="red" role="alert">{item.errors[0]}</BumbleCDText>}
          <EnvironmentEditor
            value={String(fieldValue(item))}
            change={(value) => update('variables', value)}
            changeMeta={(value) => update('variables_items', value)}
          />
        </BumbleCDStack>
      );
    }
    if (item.name === 'git_branch' && !providerFields) return null;
    if (providerFields && (item.name === 'repository' || item.name === 'git_branch')) {
      const isRepo = item.name === 'repository';
      return (
        <GitSourceSelect
          key={item.name}
          field={item}
          source={isRepo ? git.repositories : git.branches}
          value={String(fieldValue(item))}
          onChange={(value) => {
            update(item.name, value);
            if (isRepo) update('git_branch', '');
            update('revision', 'HEAD');
          }}
        />
      );
    }
    return (
      <Control
        key={item.name}
        item={item}
        value={fieldValue(item)}
        change={(value) => {
          update(item.name, value);
          if (gitForm && item.name === 'connection') {
            update('repository', '');
            update('git_branch', '');
            update('revision', !value || accounts.includes(Number(value)) ? 'HEAD' : '');
          }
        }}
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

  const volumeEditor = mountFields && (
    <BumbleCDStack gap="sm">
      <BumbleCDGroup justify="space-between" align="center">
        <BumbleCDText size="sm">Mount a named volume, a host path, or temporary memory.</BumbleCDText>
        <BumbleCDButton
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
        </BumbleCDButton>
      </BumbleCDGroup>
      {mounts.map(({ key, items }, index) => (
        <BumbleCDCard key={key}>
          <BumbleCDStack gap="sm">
            <FormFieldGrid>
              {visibleMountFields(items).map((item) => {
                const errors = initialMounts?.[index]?.find((submitted) =>
                  submitted.name.replace(/^mounts-\d+-/, '') === item.name.replace(/^mounts-\d+-/, '')
                )?.errors;
                return renderField({ ...item, errors: errors ?? item.errors });
              })}
            </FormFieldGrid>
            <div>
              <BumbleCDButton
                variant="default"
                size="xs"
                onClick={() => {
                  setDirty(true);
                  setMounts((current) => current.filter((part) => part.key !== key));
                }}
              >
                Remove mount
              </BumbleCDButton>
            </div>
          </BumbleCDStack>
        </BumbleCDCard>
      ))}
    </BumbleCDStack>
  );
  const submitButton = (
    <BumbleCDButton type="submit" color={destructive ? 'red' : undefined} loading={busy} disabled={busy || formDisabled}>
      {section.submit}
    </BumbleCDButton>
  );

  const form = (
    <form
      className={longForm ? 'wg-form wg-form-wide' : 'wg-form'}
      onChange={() => setDirty(true)}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const data: Values = { ...section.fixed };
        for (const item of section.fields) {
          if (item.disabled) continue;
          const value = fieldValue(item);
          if (value === false) continue;
          data[item.name] = value === true ? 'on' : value as string | string[];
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
        if (typeof values.variables_items === 'string') data.variables_items = values.variables_items;
        setDirty(false);
        submit(data);
      }}
    >
      <BumbleCDStack gap="md">
        {section.errors.map((message) => <BumbleCDAlert key={message} color="red">{message}</BumbleCDAlert>)}
        {grouped ? (
          <ServiceSections section={section} initialMounts={initialMounts} renderField={renderField}>
            {volumeEditor}
          </ServiceSections>
        ) : longForm ? (
          <FormFieldGrid>{section.fields.map(renderField)}</FormFieldGrid>
        ) : section.fields.map(renderField)}
        {longForm && dirty ? (
          <StickyActionBar dirty={dirty} hint="Unsaved form changes">{submitButton}</StickyActionBar>
        ) : (
          <FormActions>{submitButton}</FormActions>
        )}
      </BumbleCDStack>
    </form>
  );
  return grouped ? form : <FormSection title={section.submit}>{form}</FormSection>;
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
    <BumbleCDAlert color="yellow" title="One-time credential">
      <BumbleCDStack gap="xs">
        <BumbleCDText size="xs">Store this value now. BumbleCD will not display it again after you leave this page.</BumbleCDText>
        <BumbleCDGroup align="end" wrap="wrap">
          <div className="wg-secret-value">
            <BumbleCDTextInput
              label="Copy this credential now"
              value={value}
              readOnly
              autoComplete="off"
              styles={{ input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } }}
            />
          </div>
          <BumbleCDButton
            variant="default"
            size="sm"
            leftSection={copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
            onClick={() => void copy()}
          >
            {copied ? 'Copied' : 'Copy'}
          </BumbleCDButton>
        </BumbleCDGroup>
      </BumbleCDStack>
    </BumbleCDAlert>
  );
}

type TeamData = z.infer<typeof teamSchema>;

function groupedPermissions(permissions: TeamData['permissions']) {
  return permissions.reduce<Record<string, TeamData['permissions']>>((groups, permission) => {
    (groups[permission.group] ??= []).push(permission);
    return groups;
  }, {});
}

function TeamAccessPanel({ team, csrf, onChanged }: {
  team: TeamData;
  csrf: string;
  onChanged: () => void;
}) {
  const [rolePermissions, setRolePermissions] = useState<Record<number, string[]>>(
    () => Object.fromEntries(team.roles.map((role) => [role.id, role.permissions])),
  );
  const [memberRoles, setMemberRoles] = useState<Record<number, string>>(
    () => Object.fromEntries(team.members.map((member) => [member.id, member.role_id ? String(member.role_id) : ''])),
  );
  const [memberOverrides, setMemberOverrides] = useState<Record<number, Record<string, string>>>(() =>
    Object.fromEntries(team.members.map((member) => [member.id, Object.fromEntries(
      Object.entries(member.overrides).map(([code, value]) => [code, value ? 'allow' : 'deny']),
    )])),
  );
  const [roleName, setRoleName] = useState('');
  const [roleDescription, setRoleDescription] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function request(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) {
    const response = await fetch('/api/ui/v1/' + path, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(typeof payload.error === 'string' ? payload.error : 'Could not save access settings.');
    }
  }

  async function saveRole(role: z.infer<typeof teamRole>) {
    setBusy('role-' + role.id); setError('');
    try {
      await request('team/roles/' + role.id + '/', 'PATCH', {
        name: role.name, description: role.description, permissions: rolePermissions[role.id] ?? role.permissions,
      });
      onChanged();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save role.'); }
    finally { setBusy(''); }
  }

  async function createRole(event: React.FormEvent) {
    event.preventDefault();
    if (!roleName.trim()) return;
    setBusy('create-role'); setError('');
    try {
      await request('team/roles/', 'POST', { name: roleName, description: roleDescription, permissions: [] });
      setRoleName(''); setRoleDescription(''); onChanged();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not create role.'); }
    finally { setBusy(''); }
  }

  async function saveMember(member: z.infer<typeof teamMember>) {
    setBusy('member-' + member.id); setError('');
    const overrides = Object.fromEntries(Object.entries(memberOverrides[member.id] ?? {})
      .filter(([, value]) => value !== 'inherit')
      .map(([code, value]) => [code, value === 'allow']));
    try {
      await request('team/members/' + member.id + '/access/', 'PATCH', {
        role: memberRoles[member.id] ? Number(memberRoles[member.id]) : null, overrides,
      });
      onChanged();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save member access.'); }
    finally { setBusy(''); }
  }

  function toggleRolePermission(role: z.infer<typeof teamRole>, code: string) {
    const current = rolePermissions[role.id] ?? role.permissions;
    setRolePermissions((all) => ({ ...all, [role.id]: current.includes(code) ? current.filter((item) => item !== code) : [...current, code] }));
  }

  return (
    <BumbleCDStack gap="lg">
      <Section title="Roles" hint="Create reusable permission sets. Owners always retain full access.">
        <BumbleCDStack gap="sm">
          {team.roles.map((role) => (
            <BumbleCDCard key={role.id}>
              <BumbleCDStack gap="sm">
                <BumbleCDGroup justify="space-between" align="center">
                  <div><BumbleCDText fw={700}>{role.name}</BumbleCDText><BumbleCDText size="xs">{role.description || 'No description'} · {role.members ?? 0} member{role.members === 1 ? '' : 's'}</BumbleCDText></div>
                  {role.system && <StatusBadge state="ready" label="System" />}
                </BumbleCDGroup>
                {role.system ? <BumbleCDText size="sm">The Owner role has every permission and cannot be edited.</BumbleCDText> : (
                  <>
                    {Object.entries(groupedPermissions(team.permissions)).map(([group, permissions]) => (
                      <BumbleCDStack key={group} gap="xs">
                        <BumbleCDText size="xs" fw={700}>{group}</BumbleCDText>
                        <BumbleCDGroup gap="md" wrap="wrap">
                          {permissions.map((permission) => (
                            <BumbleCDCheckbox key={permission.codename} label={permission.label}
                              checked={(rolePermissions[role.id] ?? role.permissions).includes(permission.codename)}
                              onChange={() => toggleRolePermission(role, permission.codename)} />
                          ))}
                        </BumbleCDGroup>
                      </BumbleCDStack>
                    ))}
                    <BumbleCDButton size="xs" loading={busy === 'role-' + role.id} onClick={() => void saveRole(role)}>Save role permissions</BumbleCDButton>
                  </>
                )}
              </BumbleCDStack>
            </BumbleCDCard>
          ))}
          <form onSubmit={(event) => void createRole(event)}>
            <BumbleCDCard>
              <BumbleCDStack gap="sm">
                <BumbleCDText fw={700}>Create a role</BumbleCDText>
                <BumbleCDGroup grow align="end">
                  <BumbleCDTextInput label="Role name" value={roleName} onChange={(event) => setRoleName(event.currentTarget.value)} placeholder="Deploy operator" />
                  <BumbleCDTextInput label="Description" value={roleDescription} onChange={(event) => setRoleDescription(event.currentTarget.value)} placeholder="Can deploy services" />
                  <BumbleCDButton type="submit" loading={busy === 'create-role'}>Create role</BumbleCDButton>
                </BumbleCDGroup>
              </BumbleCDStack>
            </BumbleCDCard>
          </form>
        </BumbleCDStack>
      </Section>
      <Section title="Member access" hint="Overrides apply to one member only, even when members share a role.">
        <BumbleCDStack gap="sm">
          {team.members.map((member) => (
            <BumbleCDCard key={member.id}>
              <BumbleCDStack gap="sm">
                <BumbleCDGroup justify="space-between" align="center">
                  <div><BumbleCDText fw={700}>{member.username}</BumbleCDText><BumbleCDText size="xs">{member.email || 'No email'}{member.owner ? ' · Owner' : ''}</BumbleCDText></div>
                  <BumbleCDNativeSelect label="Role" value={memberRoles[member.id] ?? ''} disabled={member.owner}
                    data={[{ value: '', label: 'No role' }, ...team.roles.map((role) => ({ value: String(role.id), label: role.name }))]}
                    onChange={(event) => { const role = event.currentTarget.value; setMemberRoles((all) => ({ ...all, [member.id]: role })); }} />
                </BumbleCDGroup>
                {!member.owner && Object.entries(groupedPermissions(team.permissions)).map(([group, permissions]) => (
                  <BumbleCDStack key={group} gap="xs">
                    <BumbleCDText size="xs" fw={700}>{group}</BumbleCDText>
                    <BumbleCDGroup gap="sm" wrap="wrap">
                      {permissions.map((permission) => (
                        <BumbleCDNativeSelect key={permission.codename} label={permission.label}
                          value={memberOverrides[member.id]?.[permission.codename] ?? 'inherit'}
                          data={[{ value: 'inherit', label: 'Inherit role' }, { value: 'allow', label: 'Allow' }, { value: 'deny', label: 'Deny' }]}
                          onChange={(event) => { const override = event.currentTarget.value; setMemberOverrides((all) => ({ ...all, [member.id]: { ...(all[member.id] ?? {}), [permission.codename]: override } })); }} />
                      ))}
                    </BumbleCDGroup>
                  </BumbleCDStack>
                ))}
                {!member.owner && <BumbleCDButton size="xs" loading={busy === 'member-' + member.id} onClick={() => void saveMember(member)}>Save member access</BumbleCDButton>}
              </BumbleCDStack>
            </BumbleCDCard>
          ))}
        </BumbleCDStack>
      </Section>
      {error && <BumbleCDAlert color="red">{error}</BumbleCDAlert>}
    </BumbleCDStack>
  );
}

type AuditCategory = 'all' | 'deploy' | 'service' | 'team' | 'server';

export function ManagementPanel({ bootstrap }: { bootstrap: Bootstrap }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((previous) => previous + 1);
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
    setProblem('');
    setData(undefined);
    fetch('/api/ui/v1/' + base + search, { signal: controller.signal })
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
  }, [base, search, revision]);

  async function save(fields: Values, endpoint?: string) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const path = endpoint ? 'panels/' + endpoint : base + search;
      const response = await fetch('/api/ui/v1/' + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': bootstrap.csrf },
        body: JSON.stringify(fields),
      });
      const json: unknown = await response.json();
      const next = redirect.safeParse(json);
      if (response.ok && next.success) {
        const samePage = next.data.url === pathname + search;
        if (samePage) reload();
        // Fetch fresh page messages even when the Django action redirects back here.
        void navigate(next.data.url, { replace: samePage, preventScrollReset: samePage });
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
      <BumbleCDButton
        key={item.label}
        disabled={busy}
        variant="default"
        size="xs"
        color={danger ? 'red' : undefined}
        onClick={() => setPending(item)}
      >
        {item.label}
      </BumbleCDButton>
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
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow={panelEyebrow(base)}
        title={data?.title ?? 'Management'}
        actions={data?.links.length ? (
          <BumbleCDGroup>
            {data.links.slice(0, 3).map((item) => (
              <BumbleCDButton key={item.href} component={Link} to={item.href} variant="default">{item.label}</BumbleCDButton>
            ))}
          </BumbleCDGroup>
        ) : undefined}
      />

      {problem && !data && (
        statusCode === 404
          ? <MissingState />
          : statusCode === 403
            ? <UnavailableState />
            : <ErrorState title="This management page could not load" description={problem} onRetry={reload} />
      )}
      {problem && data && <BumbleCDAlert color="red">{problem}</BumbleCDAlert>}
      {!data && !problem && <LoadingState label="Loading management page" rows={3} />}

      {data?.note && (
        <BumbleCDAlert color={isDelete ? 'red' : 'blue'}>
          {data.note}
        </BumbleCDAlert>
      )}
      {data?.secret && <SecretBox value={data.secret} />}

      {(data?.action || data?.secondary_action) && (
        <BumbleCDGroup>
          {data?.action && actionButton(data.action)}
          {data?.secondary_action && actionButton(data.secondary_action)}
        </BumbleCDGroup>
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

      {isTeam && data?.team && (
        <TeamAccessPanel team={data.team} csrf={bootstrap.csrf} onChanged={reload} />
      )}

      {data?.delete_domain && (
        <section className="wg-card wg-card--danger">
          <h2 className="wg-card-title">Danger zone</h2>
          <BumbleCDText size="sm">Deleting this domain removes its edge proxy route on the next reconciliation.</BumbleCDText>
          <div>{actionButton({ label: 'Delete domain', fields: { action: 'delete' } })}</div>
        </section>
      )}

      {data && data.rows.length > 0 && !isTeam && (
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
                <BumbleCDButton variant="default" onClick={() => { setFilter(''); setAuditCat('all'); }}>
                  Clear filter
                </BumbleCDButton>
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
                        {row.actions && <BumbleCDGroup gap="xs" justify="flex-end">{row.actions.map(actionButton)}</BumbleCDGroup>}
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
                  trailing={row.actions && <BumbleCDGroup gap="xs">{row.actions.map(actionButton)}</BumbleCDGroup>}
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
    </BumbleCDStack>
  );
}
