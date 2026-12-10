import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, FormActions, LoadingState, PageHeader, WaggleAlert, WaggleButton, WaggleCard,
  WaggleNativeSelect, WaggleStack, WaggleTextarea, WaggleTextInput,
} from '@/ui';

const options = z.object({
  keys: z.array(z.object({ id: z.number(), name: z.string() })),
  roles: z.array(z.tuple([z.string(), z.string()])),
});
const input = z.object({
  name: z.string().trim().min(1).max(64),
  address: z.string().trim().min(1),
  ssh_port: z.coerce.number().int().min(1).max(65535),
  ssh_user: z.string().trim().min(1),
  ssh_key: z.coerce.number().int().positive(),
  role: z.enum(['worker', 'manager']),
  advertise_addr: z.string().trim(),
  labels: z.string(),
});

export function Onboarding({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error } = useResource('servers/add/', options);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  async function save(form: HTMLFormElement) {
    const parsed = input.safeParse(Object.fromEntries(new FormData(form)));
    if (!parsed.success) {
      setProblem('Check the hostname, SSH settings, and required fields.');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const reply = await request('servers/add/', z.object({ url: z.string().startsWith('/servers/') }),
        undefined, { body: parsed.data, csrf: bootstrap.csrf });
      setDirty(false);
      window.location.assign(reply.url);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not add the server.');
      setBusy(false);
    }
  }
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Add server" subtitle="Join a host to the Waggle Swarm over SSH" />
      {((error && data) || problem) && <WaggleAlert color="red">{problem || error?.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading server options" rows={2} />}
      {error && !data && (
        <ErrorState title="Server options could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {data?.keys.length === 0 && (
        <WaggleAlert title="SSH key required"><WaggleButton component="a" href="/keys/add/" variant="default">Add SSH key</WaggleButton></WaggleAlert>
      )}
      {!!data?.keys.length && (
        <WaggleCard withBorder maw={680}>
          <form onChange={() => setDirty(true)} onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
            <WaggleStack>
              <WaggleTextInput name="name" label="Server name" maxLength={64} required />
              <WaggleTextInput name="address" label="Hostname or IP address" required />
              <WaggleTextInput name="ssh_port" label="SSH port" type="number" min={1} max={65535} defaultValue="22" required />
              <WaggleTextInput name="ssh_user" label="SSH username" defaultValue="root" required />
              <WaggleNativeSelect name="ssh_key" label="SSH key" required data={[
                { value: '', label: 'Select an SSH key' },
                ...data.keys.map((key) => ({ value: String(key.id), label: key.name })),
              ]} />
              <WaggleNativeSelect name="role" label="Swarm role" defaultValue="worker" required
                data={data.roles.map(([value, label]) => ({ value, label }))} />
              <WaggleTextInput name="advertise_addr" label="Advertise address" />
              <WaggleTextarea name="labels" label="Node labels" description="Optional JSON object with string values." />
              <FormActions>
                <WaggleButton type="submit" loading={busy}>Add server</WaggleButton>
              </FormActions>
            </WaggleStack>
          </form>
        </WaggleCard>
      )}
    </WaggleStack>
  );
}
