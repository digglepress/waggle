import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, FormActions, FormSection, LoadingState, PageHeader, WaggleAlert, WaggleButton,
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
  const { data, error, reload } = useResource('servers/add/', options);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);

  async function save(form: HTMLFormElement) {
    if (busy) return;
    const parsed = input.safeParse(Object.fromEntries(new FormData(form)));
    if (!parsed.success) {
      setProblem('Check the hostname, SSH settings, and required fields.');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const reply = await request(
        'servers/add/',
        z.object({ url: z.string().startsWith('/servers/') }),
        undefined,
        { body: parsed.data, csrf: bootstrap.csrf },
      );
      setDirty(false);
      window.location.assign(reply.url);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not add the server.');
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Infrastructure / Servers"
        title="Add server"
        description="Join a host to the Waggle Swarm over SSH and verify its Docker engine."
        actions={<WaggleButton component="a" href="/servers/" variant="default">All servers</WaggleButton>}
      />

      {((error && data) || problem) && <WaggleAlert color="red" title="Could not add server">{problem || error?.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading server options" rows={2} />}
      {error && !data && (
        <ErrorState title="Server options could not load" description={error.message} onRetry={reload} />
      )}

      {data?.keys.length === 0 && (
        <WaggleAlert color="yellow" title="SSH key required">
          Add an SSH private key before registering a remote host.
          <div style={{ marginTop: 10 }}>
            <WaggleButton component="a" href="/keys/add/" variant="default" size="xs">Add SSH key</WaggleButton>
          </div>
        </WaggleAlert>
      )}

      {!!data?.keys.length && (
        <FormSection title="SSH connection and Swarm role" description="Waggle connects once to install Docker if needed and join the Swarm.">
          <form
            className="wg-form"
            onChange={() => setDirty(true)}
            onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}
          >
            <WaggleStack gap="sm">
              <WaggleTextInput name="name" label="Server name" maxLength={64} required />
              <WaggleTextInput name="address" label="Hostname or IP address" required />
              <div className="wg-grid wg-grid-2">
                <WaggleTextInput name="ssh_port" label="SSH port" type="number" min={1} max={65535} defaultValue="22" required />
                <WaggleTextInput name="ssh_user" label="SSH username" defaultValue="root" required />
              </div>
              <div className="wg-grid wg-grid-2">
                <WaggleNativeSelect
                  name="ssh_key"
                  label="SSH key"
                  required
                  data={[
                    { value: '', label: 'Select an SSH key' },
                    ...data.keys.map((key) => ({ value: String(key.id), label: key.name })),
                  ]}
                />
                <WaggleNativeSelect
                  name="role"
                  label="Swarm role"
                  defaultValue="worker"
                  required
                  data={data.roles.map(([value, label]) => ({ value, label }))}
                />
              </div>
              <WaggleTextInput name="advertise_addr" label="Advertise address" description="Optional Swarm advertise IP if the host has multiple interfaces." />
              <WaggleTextarea name="labels" label="Node labels" description="Optional JSON object with string values." />
              <FormActions>
                <WaggleButton type="submit" loading={busy} disabled={busy}>Add server</WaggleButton>
                <WaggleButton component="a" href="/servers/" variant="default">Cancel</WaggleButton>
              </FormActions>
            </WaggleStack>
          </form>
        </FormSection>
      )}
    </>
  );
}
