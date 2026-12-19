// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import type { Bootstrap } from '@/lib/api/contracts';
import { renderPage } from '@/test/render';

const project = { id: 1, name: 'Example project', slug: 'example' };
const env = { id: 2, name: 'Development' };
const host = { id: 3, name: 'worker-3', status: 'ready', is_local: false };
const service = {
  id: 4, slug: 'frontend', environment: env.name, project: project.name, repository: '',
  image: 'demo:1', port: 80, tags: ['web'], domains: ['web.example.org'], latest_deployment: null,
  database_engine: '', database_host: '', cluster_ready: true, route_tls: true, live: { running: 1, desired: 1 },
};
const job = {
  id: 5, service_id: 4, service: service.slug, state: 'submitted', state_label: 'Deployed',
  operation_label: 'Deploy', error: '',
};
const backup = {
  id: 6, name: 'Archive storage', endpoint: 'https://s3.example.org', bucket: 'test', region: 'region',
  prefix: '', access_key_id: 'key-id', path_style: false, configured: true,
};
const registry = { id: 7, name: 'Private registry', host: 'registry.example.org', username: '', registry_namespace: '' };
const app = '/apps/4/';

function reply(data: unknown) {
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json(data)));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('links recent resources and deployment activity to separate pages', async () => {
  reply({
    projects: 1, services: 2, active_services: 1, cluster_ready: true, nodes_ready: 1, nodes_total: 1,
    servers: [host], deployments: [job],
    recent_projects: [{ ...project, environment_count: 1, updated_at: '' }],
    recent_services: [{ ...service, database: false, updated_at: '' }],
    recent_databases: [{ ...service, id: 8, slug: 'postgres', engine: 'postgres', updated_at: '' }],
  });
  renderPage('/', { screen: 'dashboard' });
  await screen.findByText(project.name);
  const links = screen.getAllByRole('link').map(link => link.getAttribute('href'));
  expect(links).toEqual(expect.arrayContaining(['/apps/projects/1/', app, '/apps/8/', app + 'deployments/5/', '/servers/3/']));
});

const cases: [string, Bootstrap['screen'], unknown, string][] = [
  ['/apps/', 'projects', [{ ...project, environments: [env] }], project.name],
  ['/apps/projects/1/', 'project', [{ ...project, environments: [env] }], env.name],
  ['/apps/environments/2/', 'environment', { ...env, project, services: [service] }, service.slug],
  ['/apps/environments/2/new/', 'catalog', { ...env, project: project.name,
    templates: [{ key: 'postgres', name: 'PostgreSQL', description: 'Relational database', image: 'postgres:17',
      category: 'Databases', docs: '', website: '', updated: '', version: '17', outdated: false, manager: 'sql',
      databases: [], settings: [], path: '/data', port: 5432, health: '' }] }, 'PostgreSQL'],
  ['/servers/', 'servers', [host], host.name],
  ['/servers/add/', 'onboarding', { keys: [{ id: 1, name: 'Team SSH' }], roles: [['worker', 'Worker']] }, 'Team SSH'],
  ['/cluster/', 'cluster', { ready: true, nodes: [{ id: 'one', hostname: host.name, role: 'worker', state: 'ready',
    availability: 'active' }], services: [{ name: 'web-container', running: 1, desired: 1 }] }, 'web-container'],
  [app + 'history/', 'history', { name: service.slug, items: [], page: 1, pages: 1 }, 'No deployments yet'],
  [app + 'containers/', 'containers', { name: service.slug, tasks: [] }, 'No containers reported'],
  [app + 'logs/', 'logs', { name: service.slug, output: 'app started' }, 'app started'],
  [app + 'terminal/', 'terminal', { name: service.slug, replicas: [], error: '' }, 'No running replicas'],
  [app + 'files/', 'files', { name: service.slug, replicas: [], error: '' }, 'No running replicas'],
  [app + 'volumes/', 'volumes', { name: service.slug, version: '1', mounts: [], max_mounts: 8 }, 'Persistent storage and mounts'],
  [app + 'health-checks/', 'health', { name: service.slug, settings: { healthcheck: '', health_interval: 15,
    health_timeout: 5, health_start_period: 10, health_retries: 3 } }, 'Container probe'],
  ['/apps/git-integrations/github/setup/', 'oauthSetup', { name: 'GitHub', client_id: 'id',
    redirect_uri: 'https://example.org/callback/', environment: '' }, 'GitHub OAuth settings'],
  ['/team/', 'panel', { title: 'Team access', sections: [], rows: [], links: [], note: null,
    team: { roles: [], members: [], permissions: [] } }, 'Create a role'],
];

it.each(cases)('renders the %s response using the routed screen', async (path, view, body, marker) => {
  reply(body);
  renderPage(path, {
    screen: view, id: view === 'project' ? 1 : view === 'environment' || view === 'catalog' ? 2 : 4,
    provider: 'github', panelPath: 'panels/team/', owner: true,
  });
  expect((await screen.findAllByText(marker, { exact: false })).length).toBeGreaterThan(0);
});

it('exposes only the S3 section to a backup reader', async () => {
  const fetcher = reply([backup]);
  renderPage('/apps/integrations/#s3', { screen: 'integrations', integrationPermissions: ['backups.view'] });
  expect(await screen.findByText(backup.name)).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Git integrations')).not.toBeInTheDocument();
  expect(screen.queryByText('Container registries')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Edit|Add S3/ })).not.toBeInTheDocument();
});

it('offers Git and container integration setup independently of backup access', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('registries/') ? [registry] : {
    providers: [{ id: 'github', name: 'GitHub', enabled: true }], accounts: [], environment: '',
  })));
  renderPage('/apps/integrations/', { screen: 'integrations', integrationPermissions: ['integrations.manage'] });
  expect(await screen.findByText(registry.name)).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Add GitHub' })).toBeEnabled();
  expect(screen.queryByText('S3 connections')).not.toBeInTheDocument();
});

it('renders authenticated links to live TLS domains', async () => {
  reply(service);
  renderPage(app, { screen: 'service', id: 4 });
  expect(await screen.findByRole('link', { name: 'Open web.example.org' })).toHaveAttribute('href', 'https://web.example.org');
});

it('schedules backups to a selected storage connection', async () => {
  const user = userEvent.setup();
  const fetcher = reply({ name: 'pg', supported: true, interval: 0, next_run: null, storage_id: null,
    storage_connections: [backup], runs: [] });
  renderPage(app + 'backups/', { screen: 'backups', id: 4 });
  await user.selectOptions(await screen.findByRole('combobox', { name: /Backup destination/ }), '6');
  await user.selectOptions(screen.getByRole('combobox', { name: /Backup schedule/ }), '24');
  fetcher.mockResolvedValueOnce(Response.json({ message: 'Schedule saved' }));
  await user.click(screen.getByRole('button', { name: /Save schedule/i }));
  await waitFor(() => expect(fetcher.mock.calls.some(([, options]) => options.method === 'POST')).toBe(true));
  const options = fetcher.mock.calls.find(([, opt]) => opt.method === 'POST')![1];
  expect(JSON.parse(options.body)).toMatchObject({ action: 'schedule', interval: 24, storage_id: 6 });
});

it('closes the deployment stream on completion and on navigation', async () => {
  const close = vi.fn();
  const stream = Object.assign(new EventTarget(), { close });
  vi.stubGlobal('EventSource', class { constructor() { return stream; } });
  reply(job);
  const router = renderPage(app + 'deployments/5/', { screen: 'deployment', id: 4, jobId: 5 });
  await screen.findByText('frontend · Deploy');
  await waitFor(() => expect('onmessage' in stream).toBe(true));
  act(() => { stream.dispatchEvent(new MessageEvent('done', { data: JSON.stringify('submitted') })); });
  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => { await router.navigate('/unknown/'); });
  expect(close).toHaveBeenCalledTimes(2);
});

it('shows private addresses and requires confirmation to join the shared network', async () => {
  const user = userEvent.setup();
  const limits = { services: 10, cpu_millicores: null, memory_mb: 512, volumes: 0 };
  const policy = { private: true, can_manage: true, version: 'v1', network: 'env-2', limits,
    usage: { services: 1, cpu_millicores: null, memory_mb: 128, volumes: 0 } };
  const fetcher = reply({ ...env, project, services: [{ ...service, discovery: 'frontend' }], policy });
  renderPage('/apps/environments/2/', { screen: 'environment', id: 2 });
  expect((await screen.findAllByText('frontend:80')).length).toBeGreaterThan(0);
  await user.click(screen.getByRole('button', { name: 'Network & quotas' }));
  await user.selectOptions(await screen.findByLabelText('Service network'), 'shared');
  const save = screen.getByRole('button', { name: 'Save settings' });
  expect(save).toBeDisabled();
  await user.click(screen.getByLabelText(/I have stopped/));
  fetcher.mockResolvedValueOnce(Response.json({ ...policy, private: false }));
  await user.click(save);
  expect(fetcher).toHaveBeenCalledWith('/api/ui/v1/environments/2/policy/', expect.objectContaining({
    body: JSON.stringify({ version: 'v1', private: false, confirm_network: true, limits }),
  }));
});

it('submits the node labels together with their initial values', async () => {
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  const previous = { zone: 'north' };
  const fetcher = reply({ labels: previous });
  fetcher.mockResolvedValueOnce(Response.json({ ...host, address: '192.0.2.11', role: 'worker',
    availability: 'active', can_bootstrap: false, can_label: true, busy: false, has_node: true,
    memory_limit: 2048, error: '', steps: [] }));
  renderPage('/servers/3/', { screen: 'serverDetail', id: 3 });
  const input = await screen.findByDisplayValue('zone=north');
  const user = userEvent.setup();
  await user.clear(input);
  await user.type(input, 'zone=south');
  await user.click(screen.getByRole('button', { name: 'Save labels' }));
  await screen.findByText('Node labels saved.');
  expect(fetcher).toHaveBeenCalledWith('/api/ui/v1/servers/3/labels/', expect.objectContaining({
    body: JSON.stringify({ previous, labels: 'zone=south' }),
  }));
});

it.each([true, false])('shows the server memory form only to an owner (owner=%s)', async owner => {
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  reply({ ...host, address: '192.0.2.11', role: 'worker', availability: 'active', can_bootstrap: false,
    busy: false, has_node: true, memory_limit: 2048, error: '', steps: [] });
  renderPage('/servers/3/', { screen: 'serverDetail', id: 3, owner });
  await screen.findByText('Host details');
  const memory = screen.queryByLabelText(/Docker memory limit \(MiB\)/);
  if (owner) expect(memory).toHaveValue(2048);
  else expect(memory).not.toBeInTheDocument();
});

it.each([
  ['/apps/backup-storage/6/edit/', 'editBackupStorage', backup],
  ['/apps/connections/7/edit/', 'editRegistry', registry],
] as const)('edits a connection at %s without retrieving the password', async (path, view, record) => {
  reply(record);
  renderPage(path, { screen: view, id: record.id, owner: true });
  expect(await screen.findByDisplayValue(record.name)).toBeVisible();
  const secret = document.querySelector('input[type="password"]');
  expect(secret).toHaveValue('');
});

it('renders an actionable error and retries when the cluster is temporarily unavailable', async () => {
  const user = userEvent.setup();
  const fetcher = reply({ ready: false, nodes: [], services: [] });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  renderPage('/cluster/', { screen: 'cluster' });
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No nodes reported')).toBeVisible();
  expect(screen.getByText('No Swarm services')).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ['/apps/projects/new/', 'newProject', null, '/api/ui/v1/projects/'],
  ['/apps/projects/1/environments/new/', 'newEnvironment', 1, '/api/ui/v1/projects/1/'],
] as const)('retains the draft on %s when Django rejects the name', async (path, view, id, endpoint) => {
  const user = userEvent.setup();
  const fetcher = vi.fn().mockResolvedValue(Response.json({ error: 'Name already in use' }, { status: 409 }));
  vi.stubGlobal('fetch', fetcher);
  renderPage(path, { screen: view, id });
  const input = screen.getByRole('textbox', { name: /^Name/ });
  await user.type(input, 'New Target');
  expect(screen.getByText('new-target')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findAllByText('Name already in use');
  expect(input).toHaveValue('New Target');
  expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'POST' }));
  expect(sessionStorage.getItem('bumblecd-draft:' + view + ':' + (id ?? 'new'))).toBe('New Target');
});

it('applies a health check with numeric interval and retry settings', async () => {
  const user = userEvent.setup();
  const settings = { healthcheck: '', health_interval: 10, health_timeout: 4, health_retries: 2, health_start_period: 0 };
  const fetcher = reply({ name: 'frontend', settings });
  renderPage(app + 'health-checks/', { screen: 'health', id: 4 });
  await user.type(await screen.findByLabelText('Health check command'), 'check');
  fetcher.mockResolvedValueOnce(Response.json({ message: 'Updated probe' }));
  await user.click(screen.getByRole('button', { name: 'Save health check' }));
  expect(await screen.findByText('Updated probe')).toBeVisible();
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body)).toEqual({ ...settings, healthcheck: 'check' });
});

it('changes probe type without forwarding irrelevant fields, then disables the probe', async () => {
  const user = userEvent.setup();
  const settings = { healthcheck: '', health_interval: 10, health_timeout: 4, health_retries: 2, health_start_period: 0, probes: {} };
  const fetcher = reply({ name: 'frontend', settings });
  renderPage(app + 'health-checks/', { screen: 'health', id: 4 });
  const startup = await screen.findByLabelText('Startup');
  await user.selectOptions(startup, 'https');
  await user.type(screen.getByLabelText('Host'), 'example.org');
  await user.selectOptions(startup, 'command');
  await user.type(screen.getByLabelText(/^Command/), 'test -f /started');
  fetcher.mockResolvedValueOnce(Response.json({ message: 'Saved command' }));
  await user.click(screen.getByRole('button', { name: 'Save health check' }));
  expect(await screen.findByText('Saved command')).toBeVisible();
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body).probes).toEqual({
    startup: { type: 'command', command: 'test -f /started', delay: 0, interval: 10, timeout: 3, successes: 1, failures: 3 },
  });
  await user.selectOptions(startup, '');
  fetcher.mockResolvedValueOnce(Response.json({ message: 'Disabled' }));
  await user.click(screen.getByRole('button', { name: 'Save health check' }));
  expect(await screen.findByText('Disabled')).toBeVisible();
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body).probes).toEqual({});
});

const replicas = [{ id: 'first', node: 'worker-1' }, { id: 'second', node: 'worker-2' }];

it('sends a terminal command to the selected replica and displays bounded output', async () => {
  const user = userEvent.setup();
  const fetcher = reply({ name: service.slug, error: '', replicas });
  renderPage(app + 'terminal/', { screen: 'terminal', id: 4 });
  await user.selectOptions(await screen.findByLabelText('Replica'), 'second');
  await user.type(screen.getByLabelText('Command'), 'pwd');
  fetcher.mockResolvedValueOnce(Response.json({ output: '/app', truncated: true, exit_code: 0 }));
  await user.click(screen.getByRole('button', { name: 'Run command' }));
  await screen.findByText(/output truncated/);
  expect(screen.getByLabelText('Command')).toHaveValue('');
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body)).toEqual({ task: 'second', command: 'pwd' });
});

it('browses a directory and previews only the requested file', async () => {
  const user = userEvent.setup();
  const fetcher = reply({ name: service.slug, error: '', replicas });
  renderPage(app + 'files/', { screen: 'files', id: 4 });
  const browse = await screen.findByRole('button', { name: 'Browse' });
  fetcher.mockResolvedValueOnce(Response.json({ path: '/', parent: '/', truncated: false,
    entries: [{ name: 'demo.txt', kind: 'file', path: '/demo.txt' }] }));
  await user.click(browse);
  const preview = await screen.findByRole('button', { name: 'Preview' });
  fetcher.mockResolvedValueOnce(Response.json({ path: '/demo.txt', parent: '/', truncated: false, binary: false, text: 'sample' }));
  await user.click(preview);
  expect(await screen.findByText('sample')).toBeVisible();
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body)).toEqual({ task: 'first', path: '/demo.txt', action: 'preview' });
});

it('keeps a failed domain change on the management panel with inline validation', async () => {
  const user = userEvent.setup();
  const domain = { name: 'hostname', label: 'Hostname', kind: 'text', value: '', choices: [], required: true,
    disabled: false, help: '', errors: [] as string[] };
  const section = { fields: [domain], submit: 'Save domain', errors: [], fixed: { action: 'add' } };
  const panel = { title: 'Domains', sections: [section], links: [], rows: [] };
  const fetcher = reply(panel);
  renderPage(app + 'domains/', { screen: 'panel', panelPath: 'panels/services/4/domains/', id: 4 });
  const field = await screen.findByRole('textbox', { name: /Hostname/ });
  await user.type(field, 'taken.example.org');
  const updated = { ...domain, value: 'taken.example.org', errors: ['Hostname in use'] };
  fetcher.mockResolvedValueOnce(Response.json({ ...panel, sections: [{ ...section, fields: [updated] }] }, { status: 400 }));
  await user.click(screen.getByRole('button', { name: 'Save domain' }));
  await screen.findAllByText('Hostname in use');
  expect(field).toHaveValue('taken.example.org');
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body)).toEqual({ hostname: 'taken.example.org', action: 'add' });
});
