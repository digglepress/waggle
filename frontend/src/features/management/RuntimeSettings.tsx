import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Copy, Eye, EyeOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, FormSection, LoadingState, PageHeader, StickyActionBar, BumbleCDAlert, BumbleCDButton,
  BumbleCDCard, BumbleCDCheckbox, BumbleCDGroup, BumbleCDModal, BumbleCDNativeSelect, BumbleCDStack,
  BumbleCDTable, BumbleCDTextarea, BumbleCDText, BumbleCDTextInput,
} from '@/ui';

const versioned = z.object({ name: z.string(), version: z.string() });
const variableItem = z.object({
  name: z.string(),
  value: z.string(),
  value_type: z.enum(['single', 'multiline']).default('single'),
  interpolation: z.enum(['literal', 'interpolate']).default('interpolate'),
  buildtime: z.boolean().default(true),
  runtime: z.boolean().default(true),
});
type VariableItem = z.output<typeof variableItem>;
const variablesSchema = versioned.extend({ variables: z.string(), items: z.array(variableItem).default([]) });
const mount = z.object({
  type: z.enum(['volume', 'bind', 'tmpfs']),
  target: z.string(),
  read_only: z.boolean(),
  name: z.string().optional(),
  driver: z.string().optional(),
  source: z.string().optional(),
  size_mb: z.number().optional(),
});
const volumeSchema = versioned.extend({ mounts: z.array(mount), max_mounts: z.number() });
const saved = z.object({ version: z.string(), message: z.string() });

function useSave(path: string, csrf: string, initial: string) {
  const [version, setVersion] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function save(body: object) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const reply = await request(path, saved, undefined, { body: { ...body, version }, csrf });
      setVersion(reply.version);
      setMessage(reply.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save settings.');
    } finally {
      setBusy(false);
    }
  }
  return { save, busy, message, error };
}

const emptyVariable: VariableItem = {
  name: '', value: '', value_type: 'single', interpolation: 'interpolate',
  buildtime: true, runtime: true,
};

function parsePastedVariables(text: string): VariableItem[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const separator = line.indexOf('=');
      if (separator < 1) return undefined;
      const name = line.slice(0, separator).trim();
      let value = line.slice(separator + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      return { ...emptyVariable, name, value };
    }).filter((item): item is VariableItem => item !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name));
}

function formatVariableText(items: VariableItem[]) {
  return items.map((item) => {
    const value = /^[^\s#'"\\]*$/.test(item.value) ? item.value : JSON.stringify(item.value);
    return `${item.name}=${value}`;
  }).join('\n');
}

function VariablesForm({ data, path, csrf }: {
  data: z.infer<typeof variablesSchema>; path: string; csrf: string;
}) {
  const { save, busy, message, error } = useSave(path, csrf, data.version);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<'list' | 'editor'>('list');
  const [items, setItems] = useState<VariableItem[]>(() => data.items.length ? data.items : parsePastedVariables(data.variables));
  const [varsText, setVarsText] = useState(data.variables);
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<VariableItem>(emptyVariable);
  const [formError, setFormError] = useState('');
  useUnsavedChanges(dirty);
  useEffect(() => { if (message) setDirty(false); }, [message]);

  function openAdd() {
    setEditing(null);
    setDraft({ ...emptyVariable });
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(index: number) {
    const item = items[index];
    if (!item) return;
    setEditing(index);
    setDraft({ ...item });
    setFormError('');
    setModalOpen(true);
  }

  function submitDraft() {
    const valueLines = draft.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const looksLikePasted = valueLines.length > 1
      || (!draft.name.trim() && /^[A-Za-z_][A-Za-z0-9_]*=/.test(valueLines[0] ?? ''));
    const pastedText = draft.name.includes('=') ? draft.name
      : draft.value_type !== 'multiline' && looksLikePasted ? draft.value : '';
    const pasted = pastedText
      ? parsePastedVariables(pastedText)
      : [{ ...draft, name: draft.name.trim() }];
    if (!pasted.length || pasted.some((item) => !item.name)) {
      setFormError('Enter a valid variable name and value.');
      return;
    }
    const first = pasted[0];
    if (!first) {
      setFormError('Enter a valid variable name and value.');
      return;
    }
    const next = [...items];
    if (editing !== null) next.splice(editing, 1, first);
    else next.push(...pasted);
    const names = next.map((item) => item.name);
    if (new Set(names).size !== names.length) {
      setFormError('Each variable name must be unique.');
      return;
    }
    setItems(next);
    setVarsText(formatVariableText(next));
    setDirty(true);
    setModalOpen(false);
  }

  function pasteMultiple(event: React.ClipboardEvent<HTMLInputElement>) {
    const parsed = parsePastedVariables(event.clipboardData.getData('text'));
    if (parsed.length < 2 || editing !== null) return;
    if (new Set([...items, ...parsed].map((item) => item.name)).size !== items.length + parsed.length) {
      setFormError('Each variable name must be unique.');
      event.preventDefault();
      return;
    }
    event.preventDefault();
    const next = [...items, ...parsed];
    setItems(next); setVarsText(formatVariableText(next)); setDirty(true); setModalOpen(false);
  }

  return (
    <FormSection
      title="Environment variables"
      description={`${items.length} variables · applied on next rollout`}
    >
      <BumbleCDStack gap="md">
        {error && <BumbleCDAlert color="red">{error}</BumbleCDAlert>}
        {message && <BumbleCDAlert color="green">{message}</BumbleCDAlert>}
        <BumbleCDGroup justify="space-between" align="center" wrap="wrap">
          <BumbleCDText size="sm">Values stay masked, or switch to the editor for a .env-style view.</BumbleCDText>
          <BumbleCDGroup gap="sm" wrap="nowrap">
            <BumbleCDNativeSelect
              aria-label="Environment variable view"
              value={mode}
              data={[{ value: 'list', label: 'List view' }, { value: 'editor', label: '.env editor' }]}
              onChange={(event) => setMode(event.currentTarget.value as 'list' | 'editor')}
            />
            {mode === 'list' && <BumbleCDButton leftSection={<Plus size={15} />} onClick={openAdd}>Add variable</BumbleCDButton>}
          </BumbleCDGroup>
        </BumbleCDGroup>
        {mode === 'list' ? (
          <BumbleCDStack gap="sm">
            {items.length === 0 ? <BumbleCDText size="sm">No environment variables configured.</BumbleCDText> : (
              <div className="wg-table-wrap">
                <BumbleCDTable className="wg-table" striped highlightOnHover>
                  <thead><tr><th>Key</th><th>Value</th><th>Scope</th><th aria-label="Actions" /></tr></thead>
                  <tbody>{items.map((item, index) => (
                    <tr key={item.name}>
                      <td><code>{item.name}</code></td>
                      <td><code>{visible[item.name] ? item.value : '•'.repeat(Math.min(24, Math.max(8, item.value.length)))}</code></td>
                      <td><BumbleCDText size="xs">{item.buildtime ? 'build' : ''}{item.buildtime && item.runtime ? ' · ' : ''}{item.runtime ? 'runtime' : ''}</BumbleCDText></td>
                      <td><BumbleCDGroup gap="xs" justify="flex-end" wrap="nowrap">
                        <BumbleCDButton variant="default" size="xs" aria-label={visible[item.name] ? 'Hide value' : 'Show value'} onClick={() => setVisible((current) => ({ ...current, [item.name]: !current[item.name] }))}>{visible[item.name] ? <EyeOff size={15} /> : <Eye size={15} />}</BumbleCDButton>
                        <BumbleCDButton variant="default" size="xs" aria-label="Copy value" onClick={() => void navigator.clipboard?.writeText(item.value)}><Copy size={15} /></BumbleCDButton>
                        <BumbleCDButton variant="default" size="xs" aria-label="Edit variable" onClick={() => openEdit(index)}><Pencil size={15} /></BumbleCDButton>
                        <BumbleCDButton variant="default" size="xs" color="red" aria-label="Delete variable" onClick={() => { setItems((current) => current.filter((_, row) => row !== index)); setDirty(true); }}><Trash2 size={15} /></BumbleCDButton>
                      </BumbleCDGroup></td>
                    </tr>
                  ))}</tbody>
                </BumbleCDTable>
              </div>
            )}
          </BumbleCDStack>
        ) : (
          <BumbleCDTextarea
            label=".env editor"
            description="Paste or edit one NAME=value entry per line. Pasting several entries into the add form creates separate variables."
            value={varsText}
            onChange={(event) => { setVarsText(event.currentTarget.value); setItems(parsePastedVariables(event.currentTarget.value)); setDirty(true); }}
            maxLength={250000}
            minRows={12}
            autosize
            spellCheck={false}
            autoComplete="off"
            styles={{ input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } }}
          />
        )}
        <StickyActionBar dirty={dirty} hint="Unsaved variable changes">
          <BumbleCDButton loading={busy} disabled={busy} onClick={() => void save(mode === 'list' ? { items } : { variables: varsText })}>Save variables</BumbleCDButton>
        </StickyActionBar>
      </BumbleCDStack>
      <BumbleCDModal size="lg" opened={modalOpen} onClose={() => setModalOpen(false)} title={editing === null ? 'New environment variable' : 'Edit environment variable'}>
        <BumbleCDStack gap="md">
          {formError && <BumbleCDAlert color="red">{formError}</BumbleCDAlert>}
          <BumbleCDTextInput label="Name" required value={draft.name} placeholder="APP_MODE" onPaste={pasteMultiple} onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })} />
          <BumbleCDTextInput label="Value" required value={draft.value} placeholder="production" onPaste={pasteMultiple} onChange={(event) => setDraft({ ...draft, value: event.currentTarget.value })} />
          <div className="wg-grid wg-grid-2">
            <BumbleCDNativeSelect label="Value type" value={draft.value_type} data={[{ value: 'single', label: 'Single line' }, { value: 'multiline', label: 'Multiline' }]} onChange={(event) => setDraft({ ...draft, value_type: event.currentTarget.value as VariableItem['value_type'] })} />
            <BumbleCDNativeSelect label="Interpolation" value={draft.interpolation} data={[{ value: 'interpolate', label: 'Interpolate $VARIABLES' }, { value: 'literal', label: 'Literal value' }]} onChange={(event) => setDraft({ ...draft, interpolation: event.currentTarget.value as VariableItem['interpolation'] })} />
          </div>
          <div className="wg-grid wg-grid-2">
            <BumbleCDCheckbox label="Available during build" checked={draft.buildtime} onChange={(event) => setDraft({ ...draft, buildtime: event.currentTarget.checked })} />
            <BumbleCDCheckbox label="Available in the container" checked={draft.runtime} onChange={(event) => setDraft({ ...draft, runtime: event.currentTarget.checked })} />
          </div>
          <BumbleCDGroup justify="flex-end">
            <BumbleCDButton variant="default" onClick={() => setModalOpen(false)}>Cancel</BumbleCDButton>
            <BumbleCDButton onClick={submitDraft}>{editing === null ? 'Add variable' : 'Save variable'}</BumbleCDButton>
          </BumbleCDGroup>
        </BumbleCDStack>
      </BumbleCDModal>
    </FormSection>
  );
}

function VolumesForm({ data, path, csrf }: {
  data: z.infer<typeof volumeSchema>; path: string; csrf: string;
}) {
  const { save, busy, message, error } = useSave(path, csrf, data.version);
  const [rows, setRows] = useState(() => data.mounts.map((item, idx) => ({ ...item, key: idx })));
  const [removedTargets, setRemovedTargets] = useState<string[]>([]);
  const [nextKey, setNextKey] = useState(data.mounts.length);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  useEffect(() => {
    if (message) {
      setDirty(false);
      setRemovedTargets([]);
    }
  }, [message]);

  function update(key: number, changes: Partial<z.infer<typeof mount>>) {
    setDirty(true);
    setRows((current) => current.map((row) => {
      if (row.key !== key) return row;
      if (changes.type && changes.type !== row.type) {
        // Drop options specific to the previous kind of mount.
        return { key, type: changes.type, target: row.target, read_only: row.read_only };
      }
      return { ...row, ...changes };
    }));
  }

  function removeRow(row: (typeof rows)[number]) {
    setDirty(true);
    if (row.target) {
      setRemovedTargets((current) => [...current, row.target]);
    }
    setRows((current) => current.filter((item) => item.key !== row.key));
  }

  return (
    <FormSection
      title="Persistent storage and mounts"
      description="Removing a mount detaches it from future containers while keeping the underlying volume or host files."
    >
      <form
        className="wg-form wg-form-wide"
        onChange={() => setDirty(true)}
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = z.array(mount).safeParse(rows);
          if (parsed.success) void save({ mounts: parsed.data });
        }}
      >
        <BumbleCDStack gap="md">
          {error && <BumbleCDAlert color="red">{error}</BumbleCDAlert>}
          {message && <BumbleCDAlert color="green">{message}</BumbleCDAlert>}
          {removedTargets.length > 0 && (
            <BumbleCDAlert color="yellow" title="Mounts staged for removal">
              Detaching: {removedTargets.join(', ')}. Save volumes to apply; underlying data on disk is preserved.
            </BumbleCDAlert>
          )}

          {rows.length === 0 && (
            <BumbleCDText size="sm">No mounts configured. Add a named volume, host bind mount, or tmpfs below.</BumbleCDText>
          )}

          {rows.map((row) => {
            const origin = row.type === 'volume' ? (row.name || 'unnamed') : row.type === 'bind' ? (row.source || 'host path') : `${row.size_mb ?? 'auto'} MiB tmpfs`;
            return (
              <BumbleCDCard key={row.key}>
                <BumbleCDStack gap="sm">
                  <BumbleCDGroup justify="space-between" align="center" wrap="wrap">
                    <span className="wg-slug-preview">
                      <span className="wg-badge">{row.type.toUpperCase()}</span>
                      <code>{origin} → {row.target || '/path'}</code>
                      <span className="wg-badge">{row.read_only ? 'RO' : 'RW'}</span>
                    </span>
                    <BumbleCDButton variant="default" size="xs" onClick={() => removeRow(row)}>
                      Remove mount
                    </BumbleCDButton>
                  </BumbleCDGroup>
                  <div className="wg-grid wg-grid-2">
                    <BumbleCDNativeSelect
                      label="Mount type"
                      value={row.type}
                      data={[
                        { value: 'volume', label: 'Named volume' },
                        { value: 'bind', label: 'Host bind mount' },
                        { value: 'tmpfs', label: 'Temporary memory' },
                      ]}
                      onChange={(event) => update(row.key, { type: mount.shape.type.parse(event.currentTarget.value) })}
                    />
                    <BumbleCDTextInput
                      label="Container path"
                      value={row.target}
                      required
                      onChange={(event) => update(row.key, { target: event.currentTarget.value })}
                    />
                  </div>
                  {row.type === 'volume' && (
                    <div className="wg-grid wg-grid-2">
                      <BumbleCDTextInput
                        label="Volume name"
                        required
                        value={row.name ?? ''}
                        onChange={(event) => update(row.key, { name: event.currentTarget.value })}
                      />
                      <BumbleCDTextInput
                        label="Volume driver"
                        value={row.driver ?? ''}
                        onChange={(event) => update(row.key, { driver: event.currentTarget.value })}
                      />
                    </div>
                  )}
                  {row.type === 'bind' && (
                    <BumbleCDTextInput
                      label="Host path"
                      required
                      value={row.source ?? ''}
                      onChange={(event) => update(row.key, { source: event.currentTarget.value })}
                    />
                  )}
                  {row.type === 'tmpfs' && (
                    <BumbleCDTextInput
                      label="Size (MiB)"
                      type="number"
                      min={1}
                      value={row.size_mb ?? ''}
                      onChange={(event) => update(row.key, { size_mb: event.currentTarget.value ? Number(event.currentTarget.value) : undefined })}
                    />
                  )}
                  <BumbleCDCheckbox
                    label="Read-only"
                    checked={row.read_only}
                    onChange={(event) => update(row.key, { read_only: event.currentTarget.checked })}
                  />
                </BumbleCDStack>
              </BumbleCDCard>
            );
          })}

          <StickyActionBar dirty={dirty} hint="Unsaved volume changes">
            <BumbleCDButton
              variant="default"
              disabled={rows.length >= data.max_mounts}
              onClick={() => {
                setDirty(true);
                setRows((current) => [...current, { key: nextKey, type: 'volume', target: '', read_only: false }]);
                setNextKey((current) => current + 1);
              }}
            >
              Add mount
            </BumbleCDButton>
            <BumbleCDButton type="submit" loading={busy} disabled={busy}>Save volumes</BumbleCDButton>
          </StickyActionBar>
        </BumbleCDStack>
      </form>
    </FormSection>
  );
}

const runtimeSchema = z.union([variablesSchema, volumeSchema]);

export function RuntimeSettings({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/' + bootstrap.screen + '/';
  const { data, error, reload } = useResource(path, runtimeSchema);

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Service / Runtime"
        title={bootstrap.screen === 'variables' ? 'Environment variables' : 'Volumes'}
        subtitle={data?.name}
        actions={<BumbleCDButton component={Link} to={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</BumbleCDButton>}
      />
      {error && data && <BumbleCDAlert color="red">{error.message}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading runtime settings" rows={2} />}
      {error && !data && (
        <ErrorState title="Runtime settings could not load" description={error.message} onRetry={reload} />
      )}
      {data && ('mounts' in data
        ? <VolumesForm data={data} path={path} csrf={bootstrap.csrf} />
        : <VariablesForm data={data} path={path} csrf={bootstrap.csrf} />)}
    </BumbleCDStack>
  );
}
