import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import { integrationsPath } from '@/lib/routes';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, FormActions, FormSection, LoadingState, PageHeader,
  ResourceRow, Section, StatusBadge, BumbleCDAlert, BumbleCDButton, BumbleCDGroup, BumbleCDPasswordInput,
  BumbleCDStack, BumbleCDTextInput,
} from '@/ui';

import { StorageConnections } from './BackupStorage';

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

const registryList = integrationsPath + '#registries';

export function Integrations({ bootstrap }: { bootstrap: Bootstrap }) {
  const location = useLocation();
  const manage = bootstrap.integrationPermissions.includes('integrations.manage');
  const panels = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = location.hash.slice(1);
    const root = panels.current;
    if (!root || !['git', 'registries', 's3'].includes(id)) return;
    const target = root.querySelector('#' + id);
    if (!target) return;
    target.scrollIntoView();

    // Earlier sections can push the destination off screen when their lists
    // replace the loading placeholders. Correct the initial jump only once.
    const pending = Array.from(root.querySelectorAll('section > [role="status"]'));
    if (!pending.length) return;
    const observer = new MutationObserver(() => {
      if (pending.some((placeholder) => placeholder.isConnected)) return;
      observer.disconnect();
      target.scrollIntoView();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [location.hash]);

  return (
    <BumbleCDStack ref={panels} className="wg-integrations" gap="xl">
      <PageHeader eyebrow="Operate" title="Integrations" />
      {manage && <GitConnections bootstrap={bootstrap} />}
      {manage && <Registries />}
      {bootstrap.integrationPermissions.includes('backups.view') && <StorageConnections bootstrap={bootstrap} />}
    </BumbleCDStack>
  );
}

// Start the OAuth handshake from any client-side route without widening
// the current document's form-action policy to all Git providers.
function useAuthorization() {
  const [problem, setProblem] = useState('');
  const [pending, setPending] = useState(false);
  async function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setProblem('');
    const form = event.currentTarget;
    try {
      const response = await fetch(form.action, {
        method: 'POST', headers: { Accept: 'application/json' }, body: new FormData(form),
      });
      const result = z.object({
        url: z.url({ protocol: /^https$/ }).optional(),
        errors: z.record(z.string(), z.array(z.object({ message: z.string() }))).optional(),
      }).parse(await response.json());
      if (response.ok && result.url) {
        window.location.assign(result.url);
        return;
      }
      setProblem(Object.values(result.errors ?? {}).flat()[0]?.message ?? 'Could not connect your Git account.');
    } catch {
      setProblem('Unable to start authorization. Refresh the page and try again.');
    }
    setPending(false);
  }
  return { authorize, pending, problem };
}

function GitConnections({ bootstrap }: { bootstrap: Bootstrap }) {
  const location = useLocation();
  const { authorize, pending, problem } = useAuthorization();
  const { data, error, reload } = useResource('integrations/' + location.search, git);
  const [disconnect, setDisconnect] = useState<z.infer<typeof git>['accounts'][number]>();
  const disconnectForm = useRef<HTMLFormElement>(null);
  const query = data?.environment ? '?environment=' + encodeURIComponent(data.environment) : '';

  return (
    <Section
      id="git"
      title="Git integrations"
      hint="Connect a Git account to deploy from its repositories."
      actions={data?.environment && (
        <BumbleCDButton component={Link} to={'/apps/environments/' + data.environment + '/new/git/'} variant="default">
          Back to service setup
        </BumbleCDButton>
      )}
    >
      {(error && data) && <BumbleCDAlert color="red">{error.message}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading Git integrations" rows={2} />}
      {error && !data && (
        <ErrorState title="Git integrations could not load" description={error.message} onRetry={reload} />
      )}

      {problem && <BumbleCDAlert color="red" role="alert">{problem}</BumbleCDAlert>}
      {data && (
        <>
          <div className="wg-rows-panel">
            {data.providers.map((provider) => (
              <ResourceRow
                key={provider.id}
                title={provider.name}
                detail={provider.enabled ? 'OAuth configured and ready to connect.' : 'OAuth client settings are required before connecting.'}
                trailing={
                  <BumbleCDGroup gap="xs">
                    <StatusBadge
                      state={provider.enabled ? 'ready' : 'pending'}
                      label={provider.enabled ? 'Ready' : 'OAuth setup required'}
                    />
                    {bootstrap.owner && (
                      <BumbleCDButton
                        component={Link}
                        to={'/apps/git-integrations/' + provider.id + '/setup/' + query}
                        variant="default"
                        size="xs"
                      >
                        OAuth client settings
                      </BumbleCDButton>
                    )}
                    {provider.enabled && (
                      <form method="post" onSubmit={authorize} action={'/apps/connections/git/' + provider.id + '/connect/'}>
                        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                        <input type="hidden" name="environment" value={data.environment} />
                        <BumbleCDButton type="submit" disabled={pending} size="xs">Add {provider.name}</BumbleCDButton>
                      </form>
                    )}
                  </BumbleCDGroup>
                }
              />
            ))}
          </div>

          {data.accounts.length > 0 && (
            <Section title="Connected accounts">
              <div className="wg-rows-panel">
                {data.accounts.map((account) => (
                  <ResourceRow
                    key={account.id}
                    title={account.name}
                    detail={account.oauth_provider}
                    trailing={
                      <BumbleCDGroup gap="xs">
                        <StatusBadge state="active" label="Connected" />
                        <BumbleCDButton variant="default" size="xs" onClick={() => setDisconnect(account)}>
                          Disconnect
                        </BumbleCDButton>
                      </BumbleCDGroup>
                    }
                  />
                ))}
              </div>
            </Section>
          )}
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
    </Section>
  );
}

function Registries() {
  const { data, error, reload } = useResource('registries/', registries);

  return (
    <Section
      id="registries"
      title="Container registries"
      hint="Pull private images and push builds to a registry."
      actions={<BumbleCDButton component={Link} to="/apps/connections/new/registry/">Add registry</BumbleCDButton>}
    >
      {(error && data) && <BumbleCDAlert color="red">{error.message}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading registries" rows={2} />}
      {error && !data && (
        <ErrorState title="Registries could not load" description={error.message} onRetry={reload} />
      )}
      {data && (
        <div className="wg-rows-panel">
          {data.length === 0 && <ResourceRow title="No registries configured" />}
          {data.map((item) => (
            <ResourceRow
              key={item.id}
              href={'/apps/connections/' + item.id + '/edit/'}
              title={item.name}
              detail={item.host + (item.registry_namespace ? ' / ' + item.registry_namespace : '')}
              trailing={
                <BumbleCDGroup gap="xs">
                  <StatusBadge state="ready" label={item.username ? 'Authenticated' : 'Public'} />
                  <BumbleCDButton component={Link} to={'/apps/connections/' + item.id + '/edit/'} variant="default" size="xs">
                    Edit
                  </BumbleCDButton>
                </BumbleCDGroup>
              }
            />
          ))}
        </div>
      )}
    </Section>
  );
}

export function RegistryForm({ bootstrap }: { bootstrap: Bootstrap }) {
  const location = useLocation();
  const navigate = useNavigate();
  const editing = bootstrap.screen === 'editRegistry';
  const endpoint = editing ? 'registries/' + bootstrap.id + '/' : 'registries/';
  const { data, error, reload } = useResource(endpoint, registryResponse);
  const initial = data && !Array.isArray(data) ? data : undefined;
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty && !busy);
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
      const query = new URLSearchParams(location.search);
      const environment = query.get('environment');
      const returnTo = !editing && environment && /^\d+$/.test(environment)
        ? '/apps/environments/' + environment + '/new/' + (query.get('for') === 'build'
          ? 'git/?build_registry=' + item.id : 'registry/')
        : registryList;
      setDirty(false);
      void navigate(returnTo);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not save registry.');
      setBusy(false);
    }
  }

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Operate / Images"
        title={editing ? 'Edit registry' : 'Add registry'}
        actions={<BumbleCDButton component={Link} to={registryList} variant="default">Integrations</BumbleCDButton>}
      />
      {(problem || error) && <BumbleCDAlert color="red">{problem || error?.message}</BumbleCDAlert>}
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
            <BumbleCDStack gap="sm">
              <BumbleCDTextInput name="name" label="Name" required defaultValue={initial?.name} />
              <BumbleCDTextInput name="host" label="Registry host" required defaultValue={initial?.host} disabled={editing} />
              <BumbleCDTextInput name="registry_namespace" label="Image namespace" defaultValue={initial?.registry_namespace} />
              <BumbleCDTextInput name="username" label="Username" defaultValue={initial?.username} />
              <BumbleCDPasswordInput
                name="credential"
                label="Password or access token"
                autoComplete="new-password"
                description={editing ? 'Leave blank to keep the current credential.' : 'Leave both credentials blank for a public registry.'}
              />
              <FormActions>
                <BumbleCDButton type="submit" loading={busy} disabled={busy}>Save registry</BumbleCDButton>
                {editing && (
                  <BumbleCDButton variant="default" color="red" onClick={() => setConfirmRemove(true)}>
                    Remove registry
                  </BumbleCDButton>
                )}
              </FormActions>
            </BumbleCDStack>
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
    </BumbleCDStack>
  );
}

const oauthSetup = z.object({
  name: z.string(), client_id: z.string(), redirect_uri: z.string(), environment: z.string(),
});

export function OAuthSetup({ bootstrap }: { bootstrap: Bootstrap }) {
  const location = useLocation();
  const { authorize, pending, problem } = useAuthorization();
  const { data, error, reload } = useResource('integrations/' + bootstrap.provider + '/setup/' + location.search, oauthSetup);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty && !pending);

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Operate / Source control"
        title={data ? data.name + ' OAuth settings' : 'OAuth settings'}
        actions={<BumbleCDButton component={Link} to={integrationsPath + location.search + '#git'} variant="default">Integrations</BumbleCDButton>}
      />
      {(error && data) && <BumbleCDAlert color="red">{error.message}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading OAuth settings" rows={2} />}
      {error && !data && (
        <ErrorState title="OAuth settings could not load" description={error.message} onRetry={reload} />
      )}
      {problem && <BumbleCDAlert role="alert" color="red">{problem}</BumbleCDAlert>}
      {data && (
        <FormSection title="OAuth application credentials" description="Register the callback URL below in your Git provider settings.">
          <form
            className="wg-form"
            method="post"
            action={location.pathname + location.search}
            onChange={() => setDirty(true)}
            onSubmit={authorize}
          >
            <BumbleCDStack gap="sm">
              <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
              <BumbleCDTextInput label="Callback URL" value={data.redirect_uri} readOnly styles={{ input: { fontFamily: 'var(--wg-font-mono)' } }} />
              <BumbleCDTextInput name="client_id" label="Client ID" defaultValue={data.client_id} required maxLength={255} />
              <BumbleCDPasswordInput name="client_secret" label="Client secret" required maxLength={4096} autoComplete="new-password" />
              <FormActions>
                <BumbleCDButton type="submit" loading={pending}>Save and connect</BumbleCDButton>
              </FormActions>
            </BumbleCDStack>
          </form>
        </FormSection>
      )}
    </BumbleCDStack>
  );
}
