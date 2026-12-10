import { useEffect, useState } from 'react';
import { z } from 'zod';
import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, FormSection, LoadingState, PageHeader, StickyActionBar, WaggleAlert, WaggleButton,
  WaggleCard, WaggleCheckbox, WaggleGroup, WaggleNativeSelect, WaggleStack, WaggleTextarea,
  WaggleText, WaggleTextInput,
} from '@/ui';

const versioned = z.object({ name: z.string(), version: z.string() });
const variablesSchema = versioned.extend({ variables: z.string(), names: z.string() });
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

function countNonEmptyLines(value: string) {
  return value.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#')).length;
}

function VariablesForm({ data, path, csrf }: {
  data: z.infer<typeof variablesSchema>; path: string; csrf: string;
}) {
  const { save, busy, message, error } = useSave(path, csrf, data.version);
  const [dirty, setDirty] = useState(false);
  const [varsText, setVarsText] = useState(data.variables);
  const [secretsText, setSecretsText] = useState(data.names);
  useUnsavedChanges(dirty);
  useEffect(() => { if (message) setDirty(false); }, [message]);

  return (
    <FormSection
      title="Environment and Swarm secrets"
      description={`${countNonEmptyLines(varsText)} variables · ${countNonEmptyLines(secretsText)} Swarm secrets · applied on next rollout`}
    >
      <form
        className="wg-form wg-form-wide"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = z.object({ variables: z.string().max(250000), names: z.string().max(16384) })
            .safeParse(Object.fromEntries(new FormData(event.currentTarget)));
          if (parsed.success) void save(parsed.data);
        }}
      >
        <WaggleStack gap="md">
          {error && <WaggleAlert color="red">{error}</WaggleAlert>}
          {message && <WaggleAlert color="green">{message}</WaggleAlert>}
          <WaggleTextarea
            name="variables"
            label="Environment variables"
            description="Enter one NAME=value per line. Existing values remain masked in logs and exports."
            value={varsText}
            onChange={(event) => { setVarsText(event.currentTarget.value); setDirty(true); }}
            maxLength={250000}
            minRows={10}
            autosize
            spellCheck={false}
            autoComplete="off"
            styles={{ input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } }}
          />
          <WaggleTextarea
            name="names"
            label="Swarm secret names"
            description="Enter one existing Swarm secret name per line. Removed names detach the secret on the next rollout."
            value={secretsText}
            onChange={(event) => { setSecretsText(event.currentTarget.value); setDirty(true); }}
            maxLength={16384}
            minRows={3}
            spellCheck={false}
            styles={{ input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } }}
          />
          <StickyActionBar dirty={dirty} hint="Unsaved variable changes">
            <WaggleButton type="submit" loading={busy} disabled={busy}>Save variables</WaggleButton>
          </StickyActionBar>
        </WaggleStack>
      </form>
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
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...changes } : row)));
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
        <WaggleStack gap="md">
          {error && <WaggleAlert color="red">{error}</WaggleAlert>}
          {message && <WaggleAlert color="green">{message}</WaggleAlert>}
          {removedTargets.length > 0 && (
            <WaggleAlert color="yellow" title="Mounts staged for removal">
              Detaching: {removedTargets.join(', ')}. Save volumes to apply; underlying data on disk is preserved.
            </WaggleAlert>
          )}

          {rows.length === 0 && (
            <WaggleText size="sm" c="dimmed">No mounts configured. Add a named volume, host bind mount, or tmpfs below.</WaggleText>
          )}

          {rows.map((row) => {
            const origin = row.type === 'volume' ? (row.name || 'unnamed') : row.type === 'bind' ? (row.source || 'host path') : `${row.size_mb ?? 'auto'} MiB tmpfs`;
            return (
              <WaggleCard key={row.key}>
                <WaggleStack gap="sm">
                  <WaggleGroup justify="space-between" align="center" wrap="wrap">
                    <span className="wg-slug-preview">
                      <span className="wg-badge">{row.type.toUpperCase()}</span>
                      <code>{origin} → {row.target || '/path'}</code>
                      <span className="wg-badge">{row.read_only ? 'RO' : 'RW'}</span>
                    </span>
                    <WaggleButton variant="default" size="xs" onClick={() => removeRow(row)}>
                      Remove mount
                    </WaggleButton>
                  </WaggleGroup>
                  <div className="wg-grid wg-grid-2">
                    <WaggleNativeSelect
                      label="Mount type"
                      value={row.type}
                      data={[
                        { value: 'volume', label: 'Named volume' },
                        { value: 'bind', label: 'Host bind mount' },
                        { value: 'tmpfs', label: 'Temporary memory' },
                      ]}
                      onChange={(event) => update(row.key, { type: mount.shape.type.parse(event.currentTarget.value) })}
                    />
                    <WaggleTextInput
                      label="Container path"
                      value={row.target}
                      required
                      onChange={(event) => update(row.key, { target: event.currentTarget.value })}
                    />
                  </div>
                  {row.type === 'volume' && (
                    <div className="wg-grid wg-grid-2">
                      <WaggleTextInput
                        label="Volume name"
                        required
                        value={row.name ?? ''}
                        onChange={(event) => update(row.key, { name: event.currentTarget.value })}
                      />
                      <WaggleTextInput
                        label="Volume driver"
                        value={row.driver ?? ''}
                        onChange={(event) => update(row.key, { driver: event.currentTarget.value })}
                      />
                    </div>
                  )}
                  {row.type === 'bind' && (
                    <WaggleTextInput
                      label="Host path"
                      required
                      value={row.source ?? ''}
                      onChange={(event) => update(row.key, { source: event.currentTarget.value })}
                    />
                  )}
                  {row.type === 'tmpfs' && (
                    <WaggleTextInput
                      label="Size (MiB)"
                      type="number"
                      min={1}
                      value={row.size_mb ?? ''}
                      onChange={(event) => update(row.key, { size_mb: event.currentTarget.value ? Number(event.currentTarget.value) : undefined })}
                    />
                  )}
                  <WaggleCheckbox
                    label="Read-only"
                    checked={row.read_only}
                    onChange={(event) => update(row.key, { read_only: event.currentTarget.checked })}
                  />
                </WaggleStack>
              </WaggleCard>
            );
          })}

          <StickyActionBar dirty={dirty} hint="Unsaved volume changes">
            <WaggleButton
              variant="default"
              disabled={rows.length >= data.max_mounts}
              onClick={() => {
                setDirty(true);
                setRows((current) => [...current, { key: nextKey, type: 'volume', target: '', read_only: false }]);
                setNextKey((current) => current + 1);
              }}
            >
              Add mount
            </WaggleButton>
            <WaggleButton type="submit" loading={busy} disabled={busy}>Save volumes</WaggleButton>
          </StickyActionBar>
        </WaggleStack>
      </form>
    </FormSection>
  );
}

const runtimeSchema = z.union([variablesSchema, volumeSchema]);

export function RuntimeSettings({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/' + bootstrap.screen + '/';
  const { data, error, reload } = useResource(path, runtimeSchema);

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow="Service / Runtime"
        title={bootstrap.screen === 'variables' ? 'Environment variables' : 'Volumes'}
        subtitle={data?.name}
        actions={<WaggleButton component="a" href={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</WaggleButton>}
      />
      {error && data && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading runtime settings" rows={2} />}
      {error && !data && (
        <ErrorState title="Runtime settings could not load" description={error.message} onRetry={reload} />
      )}
      {data && ('mounts' in data
        ? <VolumesForm data={data} path={path} csrf={bootstrap.csrf} />
        : <VariablesForm data={data} path={path} csrf={bootstrap.csrf} />)}
    </WaggleStack>
  );
}
