import { useEffect, useState } from 'react';
import { z } from 'zod';
import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, FormActions, LoadingState, PageHeader, WaggleAlert, WaggleButton, WaggleCard,
  WaggleCheckbox, WaggleGroup, WaggleNativeSelect, WaggleStack, WaggleTextarea, WaggleText,
  WaggleTextInput,
} from '@/ui';

const versioned = z.object({ name: z.string(), version: z.string() });
const variablesSchema = versioned.extend({ variables: z.string(), names: z.string() });
const mount = z.object({
  type: z.enum(['volume', 'bind', 'tmpfs']),
  target: z.string(), read_only: z.boolean(),
  name: z.string().optional(), driver: z.string().optional(),
  source: z.string().optional(), size_mb: z.number().optional(),
});
const volumeSchema = versioned.extend({ mounts: z.array(mount), max_mounts: z.number() });
const saved = z.object({ version: z.string(), message: z.string() });

function useSave(path: string, csrf: string, initial: string) {
  const [version, setVersion] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function save(body: object) {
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

function VariablesForm({ data, path, csrf }: {
  data: z.infer<typeof variablesSchema>; path: string; csrf: string;
}) {
  const { save, busy, message, error } = useSave(path, csrf, data.version);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  useEffect(() => { if (message) setDirty(false); }, [message]);
  return (
    <WaggleCard withBorder>
      <form onChange={() => setDirty(true)} onSubmit={(event) => {
        event.preventDefault();
        const parsed = z.object({ variables: z.string().max(250000), names: z.string().max(16384) })
          .safeParse(Object.fromEntries(new FormData(event.currentTarget)));
        if (parsed.success) void save(parsed.data);
      }}>
        <WaggleStack>
          {error && <WaggleAlert color="red">{error}</WaggleAlert>}
          {message && <WaggleAlert color="green">{message}</WaggleAlert>}
          <WaggleTextarea name="variables" label="Environment variables" description="Enter one NAME=value per line."
            defaultValue={data.variables} maxLength={250000} minRows={10} autosize spellCheck={false} autoComplete="off" />
          <WaggleTextarea name="names" label="Swarm secret names" description="Enter one existing secret name per line."
            defaultValue={data.names} maxLength={16384} minRows={3} />
          <FormActions>
            <WaggleButton type="submit" loading={busy}>Save variables</WaggleButton>
          </FormActions>
        </WaggleStack>
      </form>
    </WaggleCard>
  );
}

function VolumesForm({ data, path, csrf }: {
  data: z.infer<typeof volumeSchema>; path: string; csrf: string;
}) {
  const { save, busy, message, error } = useSave(path, csrf, data.version);
  const [rows, setRows] = useState(() => data.mounts.map((item, idx) => ({ ...item, key: idx })));
  const [nextKey, setNextKey] = useState(data.mounts.length);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  useEffect(() => { if (message) setDirty(false); }, [message]);
  function update(key: number, changes: Partial<z.infer<typeof mount>>) {
    setRows((current) => current.map((row) => row.key === key ? { ...row, ...changes } : row));
  }
  return (
    <WaggleCard withBorder>
      <form onChange={() => setDirty(true)} onSubmit={(event) => {
        event.preventDefault();
        const parsed = z.array(mount).safeParse(rows);
        if (parsed.success) void save({ mounts: parsed.data });
      }}>
        <WaggleStack>
          {error && <WaggleAlert color="red">{error}</WaggleAlert>}
          {message && <WaggleAlert color="green">{message}</WaggleAlert>}
          <WaggleText size="sm">Removing a mount keeps the underlying volume or host files.</WaggleText>
          {rows.map((row) => (
            <WaggleCard key={row.key} withBorder>
              <WaggleStack>
                <WaggleNativeSelect label="Mount type" value={row.type} data={[
                  { value: 'volume', label: 'Named volume' }, { value: 'bind', label: 'Host bind mount' },
                  { value: 'tmpfs', label: 'Temporary memory' },
                ]} onChange={(event) => update(row.key, { type: mount.shape.type.parse(event.currentTarget.value) })} />
                <WaggleTextInput label="Container path" value={row.target} required
                  onChange={(event) => update(row.key, { target: event.currentTarget.value })} />
                {row.type === 'volume' && (
                  <>
                    <WaggleTextInput label="Volume name" required value={row.name ?? ''}
                      onChange={(event) => update(row.key, { name: event.currentTarget.value })} />
                    <WaggleTextInput label="Volume driver" value={row.driver ?? ''}
                      onChange={(event) => update(row.key, { driver: event.currentTarget.value })} />
                  </>
                )}
                {row.type === 'bind' && <WaggleTextInput label="Host path" required value={row.source ?? ''}
                  onChange={(event) => update(row.key, { source: event.currentTarget.value })} />}
                {row.type === 'tmpfs' && <WaggleTextInput label="Size (MiB)" type="number" min={1} value={row.size_mb ?? ''}
                  onChange={(event) => update(row.key, { size_mb: event.currentTarget.value ? Number(event.currentTarget.value) : undefined })} />}
                <WaggleCheckbox label="Read-only" checked={row.read_only}
                  onChange={(event) => update(row.key, { read_only: event.currentTarget.checked })} />
                <WaggleButton variant="default" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}>Remove mount</WaggleButton>
              </WaggleStack>
            </WaggleCard>
          ))}
          <WaggleGroup>
            <WaggleButton variant="default" disabled={rows.length >= data.max_mounts} onClick={() => {
              setRows((current) => [...current, { key: nextKey, type: 'volume', target: '', read_only: false }]);
              setNextKey((current) => current + 1);
            }}>Add mount</WaggleButton>
            <WaggleButton type="submit" loading={busy}>Save volumes</WaggleButton>
          </WaggleGroup>
        </WaggleStack>
      </form>
    </WaggleCard>
  );
}

export function RuntimeSettings({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/' + bootstrap.screen + '/';
  const { data, error } = useResource(path, runtimeSchema);
  return (
    <WaggleStack gap="lg">
      <PageHeader title={bootstrap.screen === 'variables' ? 'Environment variables' : 'Volumes'} subtitle={data?.name}
        actions={<WaggleButton component="a" href={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</WaggleButton>} />
      {error && data && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading runtime settings" rows={2} />}
      {error && !data && (
        <ErrorState title="Runtime settings could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {data && ('mounts' in data
        ? <VolumesForm data={data} path={path} csrf={bootstrap.csrf} />
        : <VariablesForm data={data} path={path} csrf={bootstrap.csrf} />)}
    </WaggleStack>
  );
}

const runtimeSchema = z.union([variablesSchema, volumeSchema]);
