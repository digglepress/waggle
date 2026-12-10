import { useRef, useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, EmptyState, ErrorState, FormActions, FormSection, LoadingState, PageHeader,
  ResourceRow, Section, StatusBadge, WaggleAlert, WaggleButton, WaggleGroup, WagglePasswordInput,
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
  const { data, error, reload } = useResource('integrations/' + window.location.search, git);
  const [disconnect, setDisconnect] = useState<z.infer<typeof git>['accounts'][number]>();
  const disconnectForm = useRef<HTMLFormElement>(null);
  const query = data?.environment ? '?environment=' + encodeURIComponent(data.environment) : '';

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow="Operate / Source control"
        title="Git integrations"
        description="Configure OAuth providers and manage connected source accounts."
        actions={data?.environment && (
          <WaggleButton component="a" href={'/apps/environments/' + data.environment + '/new/git/'} variant="default">
            Back to service setup
          </WaggleButton>
        )}
      />

      {(error && data) && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading Git integrations" rows={2} />}
      {error && !data && (
        <ErrorState title="Git integrations could not load" description={error.message} onRetry={reload} />
      )}

      {data && (
        <>
          <Section title="Providers">
            <div className="wg-rows-panel">
              {data.providers.map((provider) => (
                <ResourceRow
                  key={provider.id}
                  title={provider.name}
                  detail={provider.enabled ? 'OAuth configured and ready to connect.' : 'OAuth client settings are required before connecting.'}
                  trailing={
                    <WaggleGroup gap="xs">
                      <StatusBadge
                        state={provider.enabled ? 'ready' : 'pending'}
                        label={provider.enabled ? 'Ready' : 'OAuth setup required'}
                      />
                      {bootstrap.superuser && (
                        <WaggleButton
                          component="a"
                          href={'/apps/git-integrations/' + provider.id + '/setup/' + query}
                          variant="default"
                          size="xs"
                        >
                          OAuth client settings
                        </WaggleButton>
                      )}
                      {provider.enabled && (
                        <form method="post" action={'/apps/connections/git/' + provider.id + '/connect/'}>
                          <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                          <input type="hidden" name="environment" value={data.environment} />
                          <WaggleButton type="submit" size="xs">Add {provider.name}</WaggleButton>
                        </form>
                      )}
                    </WaggleGroup>
                  }
                />
              ))}
            </div>
          </Section>

          <Section title="Connected accounts">
            {data.accounts.length === 0 ? (
              <EmptyState
                title="No connected Git accounts"
                description="Connect a provider above to browse repositories and deploy from source."
              />
            ) : (
              <div className="wg-rows-panel">
                {data.accounts.map((account) => (
                  <ResourceRow
                    key={account.id}
                    title={account.name}
                    detail={account.oauth_provider}
                    trailing={
                      <WaggleGroup gap="xs">
                        <StatusBadge state="active" label="Connected" />
                        <WaggleButton variant="default" size="xs" onClick={() => setDisconnect(account)}>
                          Disconnect
                        </WaggleButton>
                      </WaggleGroup>
                    }
                  />
                ))}
              </div>
            )}
          </Section>
        </>
      )}

      <form
        ref={disconnectForm}
        method="post"
        hidden
        action={disconnect ? '/apps/connections/' + disconnect.id + '/git/disconnect/' : ''}
      >
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
      </form>
      <ConfirmDialog
        opened={!!disconnect}
        onClose={() => setDisconnect(undefined)}
        onConfirm={() => disconnectForm.current?.submit()}
        title={`Disconnect ${disconnect?.name ?? 'Git account'}?`}
        description={
          <span>
            Disconnect <strong>{disconnect?.name ?? 'this account'}</strong> ({disconnect?.oauth_provider}).
            Services that pull or build from repositories under this account will fail future deployments until reconnected.
          </span>
        }
        confirmLabel="Disconnect account"
      />
    </WaggleStack>
  );
}

export function Registries() {
  const { data, error, reload } = useResource('registries/', registries);

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow="Operate / Images"
        title="Container registries"
        description="Registry credentials used to pull private images and push Git builds."
        actions={<WaggleButton component="a" href="/apps/connections/new/registry/">Add registry</WaggleButton>}
      />
      {(error && data) && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading registries" rows={2} />}
      {error && !data && (
        <ErrorState title="Registries could not load" description={error.message} onRetry={reload} />
      )}
      {data?.length === 0 && (
        <EmptyState
          title="No registries configured"
          description="Add a container registry to pull private images and push builds."
        />
      )}
      {data && data.length > 0 && (
        <div className="wg-rows-panel">
          {data.map((item) => (
            <ResourceRow
              key={item.id}
              href={'/apps/connections/' + item.id + '/edit/'}
              title={item.name}
              detail={item.host + (item.registry_namespace ? ' / ' + item.registry_namespace : '')}
              trailing={
                <WaggleGroup gap="xs">
                  <StatusBadge state="ready" label={item.username ? 'Authenticated' : 'Public'} />
                  <WaggleButton component="a" href={'/apps/connections/' + item.id + '/edit/'} variant="default" size="xs">
                    Edit
                  </WaggleButton>
                </WaggleGroup>
              }
            />
          ))}
        </div>
      )}
    </WaggleStack>
  );
}

export function RegistryForm({ bootstrap }: { bootstrap: Bootstrap }) {
  const editing = bootstrap.screen === 'editRegistry';
  const endpoint = editing ? 'registries/' + bootstrap.id + '/' : 'registries/';
  const { data, error, reload } = useResource(endpoint, registryResponse);
  const initial = data && !Array.isArray(data) ? data : undefined;
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const removeForm = useRef<HTMLFormElement>(null);

  async function save(form: HTMLFormElement) {
    if (busy) return;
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
      <PageHeader
        eyebrow="Operate / Images"
        title={editing ? 'Edit registry' : 'Add registry'}
        actions={<WaggleButton component="a" href="/apps/connections/" variant="default">All registries</WaggleButton>}
      />
      {(problem || error) && <WaggleAlert color="red">{problem || error?.message}</WaggleAlert>}
      {editing && !initial && !error && <LoadingState label="Loading registry" rows={2} />}
      {editing && !initial && error && (
        <ErrorState title="Registry could not load" description={error.message} onRetry={reload} />
      )}
      {(!editing || initial) && (
        <FormSection title="Registry connection" description="Credentials are stored encrypted and never displayed again.">
          <form
            className="wg-form"
            onChange={() => setDirty(true)}
            onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}
          >
            <WaggleStack gap="sm">
              <WaggleTextInput name="name" label="Name" required defaultValue={initial?.name} />
              <WaggleTextInput name="host" label="Registry host" required defaultValue={initial?.host} disabled={editing} />
              <WaggleTextInput name="registry_namespace" label="Image namespace" defaultValue={initial?.registry_namespace} />
              <WaggleTextInput name="username" label="Username" defaultValue={initial?.username} />
              <WagglePasswordInput
                name="credential"
                label="Password or access token"
                autoComplete="new-password"
                description={editing ? 'Leave blank to keep the current credential.' : 'Leave both credentials blank for a public registry.'}
              />
              <FormActions>
                <WaggleButton type="submit" loading={busy} disabled={busy}>Save registry</WaggleButton>
                {editing && (
                  <WaggleButton variant="default" color="red" onClick={() => setConfirmRemove(true)}>
                    Remove registry
                  </WaggleButton>
                )}
              </FormActions>
            </WaggleStack>
          </form>
        </FormSection>
      )}

      <form ref={removeForm} method="post" hidden action={'/apps/connections/' + bootstrap.id + '/remove/'}>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
      </form>
      <ConfirmDialog
        opened={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => removeForm.current?.submit()}
        title={`Remove ${initial?.name ?? 'registry'}?`}
        description={
          <span>
            Remove <strong>{initial?.name ?? 'this registry'}</strong> (<code>{initial?.host}</code>) and its stored credentials.
            Services that pull or push through it will fail deployments until assigned a replacement registry.
          </span>
        }
        confirmLabel="Remove registry"
      />
    </WaggleStack>
  );
}

const oauthSetup = z.object({
  name: z.string(), client_id: z.string(), redirect_uri: z.string(), environment: z.string(),
});

export function OAuthSetup({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, reload } = useResource('integrations/' + bootstrap.provider + '/setup/' + window.location.search, oauthSetup);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow="Operate / Source control"
        title={data ? data.name + ' OAuth settings' : 'OAuth settings'}
        actions={<WaggleButton component="a" href="/apps/git-integrations/" variant="default">Git integrations</WaggleButton>}
      />
      {(error && data) && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading OAuth settings" rows={2} />}
      {error && !data && (
        <ErrorState title="OAuth settings could not load" description={error.message} onRetry={reload} />
      )}
      {data && (
        <FormSection title="OAuth application credentials" description="Register the callback URL below in your Git provider settings.">
          <form
            className="wg-form"
            method="post"
            action={window.location.pathname + window.location.search}
            onChange={() => setDirty(true)}
            onSubmit={() => setDirty(false)}
          >
            <WaggleStack gap="sm">
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <WaggleTextInput label="Callback URL" value={data.redirect_uri} readOnly styles={{ input: { fontFamily: 'var(--wg-font-mono)' } }} />
              <WaggleTextInput name="client_id" label="Client ID" defaultValue={data.client_id} required maxLength={255} />
              <WagglePasswordInput name="client_secret" label="Client secret" required maxLength={4096} autoComplete="new-password" />
              <FormActions>
                <WaggleButton type="submit">Save and connect</WaggleButton>
              </FormActions>
            </WaggleStack>
          </form>
        </FormSection>
      )}
    </WaggleStack>
  );
}
