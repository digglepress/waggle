import { useRef, useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, EmptyState, ErrorState, FormActions, LoadingState, PageHeader, ResourceRow,
  WaggleAlert, WaggleBadge, WaggleButton, WaggleCard, WaggleGroup, WagglePasswordInput,
  WaggleStack, WaggleTextInput,
} from '@/ui';

const git = z.object({
  providers: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean() })),
  accounts: z.array(z.object({ id: z.number(), name: z.string(), oauth_provider: z.string() })),
  environment: z.string(),
});
const registry = z.object({
  id: z.number(), name: z.string(), host: z.string(), username: z.string(), registry_namespace: z.string(),
});
const registries = z.array(registry);
const registryResponse = z.union([registry, registries]);
const registryInput = registry.omit({ id: true }).extend({
  name: z.string().trim().min(1), host: z.string().trim().min(1), credential: z.string().max(4096),
});

export function Integrations({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error } = useResource('integrations/' + window.location.search, git);
  const [disconnect, setDisconnect] = useState<z.infer<typeof git>['accounts'][number]>();
  const disconnectForm = useRef<HTMLFormElement>(null);
  const query = data?.environment ? '?environment=' + encodeURIComponent(data.environment) : '';
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Git integrations" actions={data?.environment && (
        <WaggleButton component="a" href={'/apps/environments/' + data.environment + '/new/git/'} variant="default">Back to service setup</WaggleButton>
      )} />
      {(error && data) && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading Git integrations" rows={2} />}
      {error && !data && (
        <ErrorState title="Git integrations could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {data?.providers.map((provider) => (
        <ResourceRow key={provider.id} title={provider.name}
          detail={provider.enabled ? 'Ready to connect' : 'OAuth client settings are required before connecting.'}
          trailing={<WaggleGroup>
            {!provider.enabled && <WaggleBadge color="gray">OAuth setup required</WaggleBadge>}
            {bootstrap.superuser && (
              <WaggleButton component="a" href={'/apps/git-integrations/' + provider.id + '/setup/' + query} variant="default">
                OAuth client settings
              </WaggleButton>
            )}
            {provider.enabled && (
              <form method="post" action={'/apps/connections/git/' + provider.id + '/connect/'}>
                <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                <input type="hidden" name="environment" value={data.environment} />
                <WaggleButton type="submit">Add {provider.name}</WaggleButton>
              </form>
            )}
          </WaggleGroup>} />
      ))}
      {data && <PageHeader title="Connected accounts" />}
      {data?.accounts.length === 0 && (
        <EmptyState title="No connected Git accounts"
          description="Connect a provider above to browse repositories and deploy from source." />
      )}
      {data?.accounts.map((account) => (
        <ResourceRow key={account.id} title={account.name} detail={account.oauth_provider}
          trailing={<WaggleButton variant="default" onClick={() => setDisconnect(account)}>Disconnect</WaggleButton>} />
      ))}
      <form ref={disconnectForm} method="post" hidden
        action={disconnect ? '/apps/connections/' + disconnect.id + '/git/disconnect/' : ''}>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
      </form>
      <ConfirmDialog opened={!!disconnect} onClose={() => setDisconnect(undefined)}
        onConfirm={() => disconnectForm.current?.submit()}
        title="Disconnect Git account?"
        description={<>Disconnect <strong>{disconnect?.name ?? 'this account'}</strong>. Services that deploy with this account will need to reconnect before their next deployment.</>}
        confirmLabel="Disconnect account" />
    </WaggleStack>
  );
}

export function Registries() {
  const { data, error } = useResource('registries/', registries);
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Container registries" actions={
        <WaggleButton component="a" href="/apps/connections/new/registry/">Add registry</WaggleButton>
      } />
      {(error && data) && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading registries" rows={2} />}
      {error && !data && (
        <ErrorState title="Registries could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {data?.length === 0 && (
        <EmptyState title="No registries configured"
          description="Add a container registry to pull private images and push builds." />
      )}
      {data?.map((item) => (
        <ResourceRow key={item.id} href={'/apps/connections/' + item.id + '/edit/'} title={item.name} detail={item.host} />
      ))}
    </WaggleStack>
  );
}

export function RegistryForm({ bootstrap }: { bootstrap: Bootstrap }) {
  const editing = bootstrap.screen === 'editRegistry';
  const endpoint = editing ? 'registries/' + bootstrap.id + '/' : 'registries/';
  const { data, error } = useResource(endpoint, registryResponse);
  const initial = data && !Array.isArray(data) ? data : undefined;
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const removeForm = useRef<HTMLFormElement>(null);

  async function save(form: HTMLFormElement) {
    const values = Object.fromEntries(new FormData(form));
    const parsed = registryInput.safeParse({ ...values, host: initial?.host ?? values.host });
    if (!parsed.success) {
      setProblem('Enter a name and registry host.');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const item = await request(endpoint, z.object({ id: z.number() }), undefined, {
        body: parsed.data, csrf: bootstrap.csrf,
      });
      const query = new URLSearchParams(window.location.search);
      const environment = query.get('environment');
      const returnTo = !editing && environment && /^\d+$/.test(environment)
        ? '/apps/environments/' + environment + '/new/' + (query.get('for') === 'build'
          ? 'git/?build_registry=' + item.id : 'registry/')
        : '/apps/connections/';
      setDirty(false);
      window.location.assign(returnTo);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not save registry.');
      setBusy(false);
    }
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader title={editing ? 'Edit registry' : 'Add registry'} />
      {(problem || error) && <WaggleAlert color="red">{problem || error?.message}</WaggleAlert>}
      {editing && !initial && !error && <LoadingState label="Loading registry" rows={2} />}
      {editing && !initial && error && (
        <ErrorState title="Registry could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {(!editing || initial) && (
        <WaggleCard withBorder maw={680}>
          <form onChange={() => setDirty(true)} onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
            <WaggleStack>
              <WaggleTextInput name="name" label="Name" required defaultValue={initial?.name} />
              <WaggleTextInput name="host" label="Registry host" required defaultValue={initial?.host} disabled={editing} />
              <WaggleTextInput name="registry_namespace" label="Image namespace" defaultValue={initial?.registry_namespace} />
              <WaggleTextInput name="username" label="Username" defaultValue={initial?.username} />
              <WagglePasswordInput name="credential" label="Password or access token" autoComplete="new-password"
                description={editing ? 'Leave blank to keep the current credential.' : 'Leave both credentials blank for a public registry.'} />
              <WaggleGroup>
                <WaggleButton type="submit" loading={busy}>Save registry</WaggleButton>
                {editing && <WaggleButton variant="default" onClick={() => setConfirmRemove(true)}>Remove registry</WaggleButton>}
              </WaggleGroup>
            </WaggleStack>
          </form>
        </WaggleCard>
      )}
      <form ref={removeForm} method="post" hidden
        action={'/apps/connections/' + bootstrap.id + '/remove/'}>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
      </form>
      <ConfirmDialog opened={confirmRemove} onClose={() => setConfirmRemove(false)}
        onConfirm={() => removeForm.current?.submit()}
        title="Remove registry?"
        description={<>Remove <strong>{initial?.name ?? 'this registry'}</strong> and its stored credentials. Services that pull or push through it will need a replacement registry before their next deployment.</>}
        confirmLabel="Remove registry" />
    </WaggleStack>
  );
}

const oauthSetup = z.object({
  name: z.string(), client_id: z.string(), redirect_uri: z.string(), environment: z.string(),
});

export function OAuthSetup({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error } = useResource('integrations/' + bootstrap.provider + '/setup/' + window.location.search, oauthSetup);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  return (
    <WaggleStack gap="lg">
      <PageHeader title={data ? data.name + ' OAuth settings' : 'OAuth settings'} />
      {(error && data) && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading OAuth settings" rows={2} />}
      {error && !data && (
        <ErrorState title="OAuth settings could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {data && (
        <WaggleCard withBorder maw={680}>
          <form method="post" action={window.location.pathname + window.location.search}
            onChange={() => setDirty(true)} onSubmit={() => setDirty(false)}>
            <WaggleStack>
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <WaggleTextInput label="Callback URL" value={data.redirect_uri} readOnly />
              <WaggleTextInput name="client_id" label="Client ID" defaultValue={data.client_id} required maxLength={255} />
              <WagglePasswordInput name="client_secret" label="Client secret" required maxLength={4096} autoComplete="new-password" />
              <FormActions>
                <WaggleButton type="submit">Save and connect</WaggleButton>
              </FormActions>
            </WaggleStack>
          </form>
        </WaggleCard>
      )}
    </WaggleStack>
  );
}
