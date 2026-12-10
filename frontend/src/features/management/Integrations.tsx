import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, ResourceRow, WaggleAlert, WaggleBadge, WaggleButton, WaggleCard, WaggleGroup,
  WaggleModal, WagglePasswordInput, WaggleStack, WaggleText, WaggleTextInput,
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
  const query = data?.environment ? '?environment=' + encodeURIComponent(data.environment) : '';
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Git integrations" actions={data?.environment && (
        <WaggleButton component="a" href={'/apps/environments/' + data.environment + '/new/git/'} variant="default">Back to service setup</WaggleButton>
      )} />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {data?.providers.map((provider) => (
        <WaggleCard key={provider.id} withBorder>
          <WaggleGroup justify="space-between">
            <WaggleText fw={650}>{provider.name}</WaggleText>
            <WaggleGroup>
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
            </WaggleGroup>
          </WaggleGroup>
        </WaggleCard>
      ))}
      {data && <PageHeader title="Connected accounts" />}
      {data?.accounts.length === 0 && <WaggleText size="sm">No connected Git accounts.</WaggleText>}
      {data?.accounts.map((account) => (
        <WaggleCard key={account.id} withBorder>
          <WaggleGroup justify="space-between">
            <WaggleText>{account.name}</WaggleText>
            <WaggleButton variant="default" onClick={() => setDisconnect(account)}>Disconnect</WaggleButton>
          </WaggleGroup>
        </WaggleCard>
      ))}
      <WaggleModal opened={!!disconnect} onClose={() => setDisconnect(undefined)} title="Disconnect Git account?">
        {disconnect && (
          <form method="post" action={'/apps/connections/' + disconnect.id + '/git/disconnect/'}>
            <WaggleStack>
              <WaggleText>Services using {disconnect.name} will need to reconnect before deploying.</WaggleText>
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <WaggleButton type="submit" color="red">Disconnect account</WaggleButton>
            </WaggleStack>
          </form>
        )}
      </WaggleModal>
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
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {data?.length === 0 && <WaggleText size="sm">No registries configured.</WaggleText>}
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
      window.location.assign(returnTo);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not save registry.');
      setBusy(false);
    }
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader title={editing ? 'Edit registry' : 'Add registry'} />
      {(problem || error) && <WaggleAlert color="red">{problem || error}</WaggleAlert>}
      {(!editing || initial) && (
        <WaggleCard withBorder maw={680}>
          <form onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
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
      <WaggleModal opened={confirmRemove} onClose={() => setConfirmRemove(false)} title="Remove registry?">
        <form method="post" action={'/apps/connections/' + bootstrap.id + '/remove/'}>
          <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
          <WaggleButton type="submit" color="red">Remove registry</WaggleButton>
        </form>
      </WaggleModal>
    </WaggleStack>
  );
}

const oauthSetup = z.object({
  name: z.string(), client_id: z.string(), redirect_uri: z.string(), environment: z.string(),
});

export function OAuthSetup({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error } = useResource('integrations/' + bootstrap.provider + '/setup/' + window.location.search, oauthSetup);
  return (
    <WaggleStack gap="lg">
      <PageHeader title={data ? data.name + ' OAuth settings' : 'OAuth settings'} />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {data && (
        <WaggleCard withBorder maw={680}>
          <form method="post" action={window.location.pathname + window.location.search}>
            <WaggleStack>
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <WaggleTextInput label="Callback URL" value={data.redirect_uri} readOnly />
              <WaggleTextInput name="client_id" label="Client ID" defaultValue={data.client_id} required maxLength={255} />
              <WagglePasswordInput name="client_secret" label="Client secret" required maxLength={4096} autoComplete="new-password" />
              <WaggleButton type="submit">Save and connect</WaggleButton>
            </WaggleStack>
          </form>
        </WaggleCard>
      )}
    </WaggleStack>
  );
}
