import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, FormActions, FormSection, LoadingState, PageHeader, BumbleCDAlert, BumbleCDButton,
  BumbleCDNativeSelect, BumbleCDStack, BumbleCDTextarea, BumbleCDTextInput,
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
  const navigate = useNavigate();
  const { data, error, reload } = useResource('servers/add/', options);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty && !busy);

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
      void navigate(reply.url);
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
        description="Join a host to the BumbleCD Swarm over SSH and verify its Docker engine."
        actions={<BumbleCDButton component={Link} to="/servers/" variant="default">All servers</BumbleCDButton>}
      />

      {((error && data) || problem) && <BumbleCDAlert color="red" title="Could not add server">{problem || error?.message}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading server options" rows={2} />}
      {error && !data && (
        <ErrorState title="Server options could not load" description={error.message} onRetry={reload} />
      )}

      {data?.keys.length === 0 && (
        <BumbleCDAlert color="yellow" title="SSH key required">
          Add an SSH private key before registering a remote host.
          <div className="wg-alert-action">
            <BumbleCDButton component={Link} to="/keys/add/" variant="default" size="xs">Add SSH key</BumbleCDButton>
          </div>
        </BumbleCDAlert>
      )}

      {!!data?.keys.length && (
        <FormSection title="SSH connection and Swarm role" description="BumbleCD connects once to install Docker if needed and join the Swarm.">
          <form
            className="wg-form"
            onChange={() => setDirty(true)}
            onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}
          >
            <BumbleCDStack gap="sm">
              <BumbleCDTextInput name="name" label="Server name" maxLength={64} required />
              <BumbleCDTextInput name="address" label="Hostname or IP address" required />
              <div className="wg-grid wg-grid-2">
                <BumbleCDTextInput name="ssh_port" label="SSH port" type="number" min={1} max={65535} defaultValue="22" required />
                <BumbleCDTextInput name="ssh_user" label="SSH username" defaultValue="root" required />
              </div>
              <div className="wg-grid wg-grid-2">
                <BumbleCDNativeSelect
                  name="ssh_key"
                  label="SSH key"
                  required
                  data={[
                    { value: '', label: 'Select an SSH key' },
                    ...data.keys.map((key) => ({ value: String(key.id), label: key.name })),
                  ]}
                />
                <BumbleCDNativeSelect
                  name="role"
                  label="Swarm role"
                  defaultValue="worker"
                  required
                  data={data.roles.map(([value, label]) => ({ value, label }))}
                />
              </div>
              <BumbleCDTextInput name="advertise_addr" label="Advertise address" description="Optional Swarm advertise IP if the host has multiple interfaces." />
              <BumbleCDTextarea name="labels" label="Node labels" description="Optional JSON object with string values." />
              <FormActions>
                <BumbleCDButton type="submit" loading={busy} disabled={busy}>Add server</BumbleCDButton>
                <BumbleCDButton component={Link} to="/servers/" variant="default">Cancel</BumbleCDButton>
              </FormActions>
            </BumbleCDStack>
          </form>
        </FormSection>
      )}
    </>
  );
}
