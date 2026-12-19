// Run only against the isolated, loopback-bound deploy/lab.sh fixture.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

const name = process.env.BUMBLECD_LAB_NAME || 'bumblecd-qa';
assert.match(name, /^[a-z][a-z0-9-]{0,31}$/);
const manager = name + '-manager';
const port = Number(process.env.BUMBLECD_LAB_PORT || 8088);
const baseURL = 'http://127.0.0.1:' + port;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const engine = (...args) => docker('exec', manager, 'docker', ...args);
const endpoint = process.env.DOCKER_HOST || docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
assert.match(endpoint, /^(unix|npipe):/);
for (const node of [manager, name + '-worker-1', name + '-worker-2']) {
  const info = JSON.parse(docker('inspect', node))[0];
  assert.equal(info.Config.Labels['io.bumblecd.lab'], name);
  assert.equal(info.Config.Image, 'docker:28.5.2-dind');
}
assert.equal(docker('port', manager, '8000/tcp'), '127.0.0.1:' + port);
assert.equal(engine('node', 'ls', '--format', '{{.Status}}').split('\n').filter(status => status === 'Ready').length, 3);
// Cache the exact test images in the isolated engines even if the workers
// cannot pull from Docker Hub directly. Stream image archives in binary mode.
async function cacheImage(image, nodes) {
  for (const node of nodes) {
    if (docker('exec', node, 'docker', 'image', 'ls', '-q', image)) continue;
    if (!docker('image', 'ls', '-q', image)) {
      execFileSync('docker', ['pull', image], { stdio: 'inherit', timeout: 300000 });
    }
    const save = spawn('docker', ['image', 'save', image], { stdio: ['ignore', 'pipe', 'inherit'] });
    const load = spawn('docker', ['exec', '-i', node, 'docker', 'image', 'load'], { stdio: ['pipe', 'inherit', 'inherit'] });
    const [[saved], [loaded]] = await Promise.all([
      once(save, 'exit'), once(load, 'exit'), pipeline(save.stdout, load.stdin),
    ]);
    assert.equal(saved, 0);
    assert.equal(loaded, 0);
  }
}

async function withManagerActive(action) {
  const previous = engine('node', 'inspect', manager, '--format', '{{.Spec.Availability}}');
  if (previous === 'active') return action();
  assert.equal(previous, 'drain');
  engine('node', 'update', '--availability', 'active', manager);
  try {
    return await action();
  } finally {
    engine('node', 'update', '--availability', previous, manager);
  }
}

const workers = [name + '-worker-1', name + '-worker-2'];
await cacheImage('traefik/whoami:v1.11', workers);
await cacheImage('postgres:17', [manager, workers[1]]);
await cacheImage('traefik:v3.6', [manager]);
// Refresh only the disposable ingress from an older lab fixture.
const ingress = engine('ps', '--filter', 'name=^/qa-ingress$', '-q');
if (ingress && (engine('inspect', '--format', '{{index .Config.Labels "bumblecd.environment-access"}}', ingress) !== 'edge' ||
    !engine('inspect', '--format', '{{json .Config.Cmd}}', ingress).includes('--metrics.prometheus.entrypoint=bumblecdmetrics'))) {
  assert.equal(engine('inspect', '--format', '{{.Config.Image}}', ingress), 'traefik:v3.6');
  engine('stop', ingress);
}
if (!engine('ps', '--filter', 'name=^/qa-ingress$', '-q')) {
  await withManagerActive(async () => {
    await delay(3000);
    engine('run', '--rm', '-d', '--name', 'qa-ingress', '--label', 'bumblecd.environment-access=edge', '--network', 'paas_proxy',
      '-p', '127.0.0.1:8880:80', '-v', '/var/run/docker.sock:/var/run/docker.sock:ro', '-v', 'bumblecd-routes:/etc/traefik/dynamic:ro',
      'traefik:v3.6', '--providers.file.directory=/etc/traefik/dynamic',
      '--entrypoints.bumblecdmetrics.address=127.0.0.1:9100', '--metrics.prometheus.entrypoint=bumblecdmetrics',
      '--providers.swarm.endpoint=unix:///var/run/docker.sock', '--providers.swarm.exposedbydefault=false',
      '--providers.swarm.refreshSeconds=2s', '--entrypoints.web.address=:80');
  });
}

const run = randomBytes(4).toString('hex');
const browser = await chromium.launch({ channel: process.env.BUMBLECD_BROWSER_CHANNEL });
const page = await browser.newPage({ baseURL, viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
let csrf;

async function api(path, data) {
  let response;
  try {
    response = await page.request.fetch('/api/ui/v1/' + path, {
      method: data ? 'POST' : 'GET', data, headers: { 'X-CSRFToken': csrf },
      // A closed keep-alive connection can reset a poll. Never replay writes.
      maxRetries: data ? 0 : 3,
    });
  } catch (error) {
    // Playwright's raw request log may include session cookies.
    throw new Error(path + ' request failed (' + (error.code || error.name) + ')');
  }
  if (!response.ok()) {
    const body = await response.json().catch(() => ({}));
    throw new Error(path + ' HTTP ' + response.status() + ' ' + JSON.stringify(body.error || body.detail || body.errors || body.sections?.[0]?.errors || (Array.isArray(body) ? body[0] : '')));
  }
  return response.json();
}

async function until(label, check, timeout = 150000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await check();
    if (result) {
      console.log('OK', label);
      return result;
    }
    await delay(2000);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function waitForDeployment(id, job) {
  return until('service ' + id + ' deployment ' + job, async () => {
    const current = await api('services/' + id + '/deployments/' + job + '/');
    if (current.state === 'failed') throw new Error(current.error);
    return current.state === 'submitted';
  });
}

async function lifecycle(id, operation) {
  const result = await api('services/' + id + '/actions/', { operation });
  await waitForDeployment(id, result.deployment.id);
}

async function route(host, present = true) {
  await until('routing ' + host, async () => {
    try {
      const body = docker('exec', manager, 'wget', '-qO-', '-T', '5', '--header', 'Host: ' + host, 'http://127.0.0.1:8880/');
      return present && body.includes('Hostname:');
    } catch (error) {
      return !present && error.stderr?.includes('404');
    }
  }, 45000);
}

async function backup(id, action, options = {}) {
  const path = 'services/' + id + '/backups/';
  await api(path, { action, ...options });
  return until('postgres ' + action, async () => {
    const record = (await api(path)).runs[0];
    if (!record || record.id === options.source) return false;
    if (record?.state === 'failed') throw new Error(record.error);
    return record?.state === 'ready' && record;
  });
}

async function storageBackup(env, id, sql, provider) {
  const node = engine('node', 'inspect', workers[0], '--format', '{{.ID}}');
  const catalog = await api('environments/' + env + '/catalog/');
  const template = catalog.templates.find(item => item.key === provider);
  await cacheImage(template.image, [workers[0]]);
  const created = await api('environments/' + env + '/install/', {
    template: provider, slug: provider + '-' + run, node,
  });
  await waitForDeployment(created.id, created.job);
  const path = 'services/' + created.id + '/manage/storage/';
  const bucket = 'archive-' + provider + '-' + run;
  await api(path, { action: 'create_bucket', bucket });
  await api(path, { action: 'backup', bucket });
  const dest = (await api('backup-storage/')).find(item => item.bucket === bucket);
  assert.ok(dest?.configured);
  const backups = 'services/' + id + '/backups/';
  await api(backups, { action: 'schedule', storage_id: dest.id, interval: 0 });
  const source = await backup(id, 'backup');
  assert.equal(source.destination, dest.name);
  // Force the restore to fetch the object, keeping the test's original archive.
  const web = engine('ps', '-q', '--filter', 'label=com.docker.compose.service=web');
  const file = '/var/lib/bumblecd/database-backups/' + id + '-' + source.id + '.dump';
  engine('exec', web, 'mv', file, file + '.local');
  const target = 'restore_' + provider;
  await backup(id, 'restore', { target, source: source.id });
  assert.equal(await sql(target, 'SELECT sum(id) FROM probe'), '42');
  await api(backups, { action: 'schedule', storage_id: null, interval: 0 });
  await lifecycle(created.id, 'stop');
  console.log('OK ' + provider + ' private S3 backup and remote recovery');
}

async function stackBatch(id, instances, deploy = true) {
  const stack = await api('services/' + id + '/stacks/', { name: 'stack-' + run + '-' + id });
  const path = 'stacks/' + stack.id + '/';
  const review = await api(path + 'plan/', { version: stack.version, deploy, instances });
  const applied = await api(path + 'apply/', { run: review.run });
  const repeat = await api(path + 'apply/', { run: review.run });
  assert.deepEqual(repeat.instances.map(i => i.service), applied.instances.map(i => i.service));
  return applied;
}

async function replicaFailure(env, registry, otherNetwork) {
  await cacheImage('alpine:3.22', [manager, ...workers]);
  const created = await api('panels/environments/' + env + '/new/registry/', {
    slug: 'heal-' + run, connection: String(registry.id), image: 'alpine:3.22', port: '80', replicas: '2',
    node_role: 'worker', max_per_node: '1', container_command: 'sleep 1200',
    probes: JSON.stringify({
      readiness: { type: 'command', command: 'test ! -f /tmp/busy', interval: 5, failures: 1 },
      liveness: { type: 'command', command: 'test ! -f /tmp/sick', interval: 5, failures: 1 },
    }),
  });
  const id = created.url.split('/')[2];
  const service = 'services/' + id + '/';
  await lifecycle(id, 'deploy');
  try {
    const nodes = engine('service', 'ps', 'bumblecd-service-' + id + '-heal-' + run,
      '--filter', 'desired-state=running', '--format', '{{.Node}}').split(/\r?\n/);
    assert.deepEqual(nodes.sort(), [...workers].sort());
    if (otherNetwork) {
      const { policy } = await api('environments/' + env + '/');
      assert.notEqual(policy.network, otherNetwork);
      const lookup = host => engine('run', '--rm', '--network', policy.network, 'alpine:3.22',
        'sh', '-c', 'getent hosts "$1" || echo missing', 'sh', host);
      assert.notEqual(lookup('heal-' + run), 'missing');
      assert.equal(lookup('web-' + run), 'missing');
      console.log('OK cross-environment DNS isolation');
    }
    const tasks = async () => (await api(service + 'terminal/')).replicas.map(row => row.id);
    const [target, other] = await tasks();
    assert.ok(target && other);
    const signal = async command => assert.equal((await api(service + 'terminal/', { task: target, command })).exit_code, 0);
    await signal('touch /tmp/busy');
    await until('readiness failure without a restart', async () => (await api(service)).runtime.state === 'unready');
    assert.deepEqual(new Set(await tasks()), new Set([target, other]));
    await signal('rm /tmp/busy && touch /tmp/sick');
    await until('Swarm replaced only the failed replica', async () => {
      const ids = await tasks();
      return ids.length === 2 && ids.includes(other) && !ids.includes(target) &&
        (await api(service)).runtime.state === 'healthy';
    });
  } finally {
    await lifecycle(id, 'stop');
  }
}

async function recovery(id, host) {
  const service = 'services/' + id + '/';
  const swarmName = 'bumblecd-service-' + id + '-web-' + run;
  const label = 'traefik.http.routers.' + swarmName + '.rule';
  const rule = () => JSON.parse(engine('service', 'inspect', swarmName))[0].Spec.Labels[label];
  const original = rule();
  assert.ok(original.includes(host));
  engine('service', 'update', '--detach=true', '--label-rm', label, swarmName);
  await until('repaired applied route', () => rule() === original);
  await route(host);
  const worker = engine('ps', '-q', '--filter', 'label=com.docker.compose.service=worker');
  const { settings } = await api(service + 'health/');
  const probes = {
    startup: { type: 'tcp', port: 80, interval: 2 },
    readiness: { type: 'http', port: 80, path: '/health', interval: 2, failures: 1 },
    liveness: { type: 'tcp', port: 80, interval: 3 },
  };
  await api(service + 'health/', { ...settings, probes });
  await lifecycle(id, 'deploy');
  await route(host);
  await until('ready replicas and cluster events', async () => {
    const { runtime, events } = await api(service);
    return runtime.state === 'healthy' && runtime.replicas.length === 2 &&
      runtime.replicas.every(replica => replica.checks.readiness === 'passed') &&
      events.some(event => event.code === 'probe.startup.passed');
  });
  // whoami lets us change the HTTP health status of one specific replica.
  const targets = () => Object.values(JSON.parse(engine('exec', worker, 'cat',
    '/run/bumblecd-routes/service-' + id + '.yml')).http.services)[0].loadBalancer.servers.map(s => s.url);
  const [first, second] = targets();
  assert.ok(first && second);
  const setHealth = code => engine('exec', worker, 'python', '-c',
    'import sys,urllib.request; urllib.request.urlopen(sys.argv[1], sys.argv[2].encode(), timeout=3).close()',
    first + '/health', String(code));
  setHealth(503);
  await until('unready replica removed from proxy', async () =>
    (await api(service)).runtime.state === 'unready' && targets().length === 1 && targets()[0] === second);
  // Allow the Traefik file provider's refresh throttle to elapse.
  await delay(3000);
  for (let i = 0; i < 4; i++) {
    docker('exec', manager, 'wget', '-qO-', '-T', '5', '--header', 'Host: ' + host, 'http://127.0.0.1:8880/health');
  }
  setHealth(200);
  await until('same replica back in rotation', async () =>
    (await api(service)).runtime.state === 'healthy' && targets().includes(first));
  await lifecycle(id, 'restart');
  await route(host);
  await lifecycle(id, 'stop');
}

async function stackDeployment(id, environment) {
  const hostname = 'stack-' + run + '.example.org';
  const batch = await stackBatch(id, [
    { environment, slug: 'copy-' + run, domains: [{ hostname }], values: { replicas: 1 } },
    { environment, slug: 'broken-' + run, values: { replicas: 1, container_entrypoint: '["/missing-program"]' } },
  ]);
  const [healthy, broken] = batch.instances;
  await waitForDeployment(healthy.service, healthy.job);
  await route(hostname);
  const volume = (pk, slug) => engine('service', 'inspect', 'bumblecd-service-' + pk + '-' + slug,
    '--format', '{{(index .Spec.TaskTemplate.ContainerSpec.Mounts 0).Source}}');
  assert.notEqual(volume(id, 'web-' + run), volume(healthy.service, healthy.slug));
  const partial = await until('one failed deployment, one healthy service', async () => {
    const result = await api('stack-runs/' + batch.run + '/');
    return result.state === 'partial' && result;
  }, 420000);
  assert.equal(partial.instances.find(i => i.service === broken.service).state, 'failed');
  await route(hostname);
  await lifecycle(broken.service, 'stop');
  await lifecycle(healthy.service, 'stop');
}

async function database(env, providers = ['garage', 'silo']) {
  const node = engine('node', 'inspect', name + '-worker-2', '--format', '{{.ID}}');
  const created = await api('panels/environments/' + env + '/databases/postgres/', {
    slug: 'pg-' + run, node, username: 'bumblecd', database: 'bumblecd',
  });
  const id = created.url.split('/')[2];
  const copies = await stackBatch(id, ['first', 'second'].map(prefix => ({
    environment: env, slug: prefix + '-' + run, node,
  })), false);
  const ids = [Number(id), ...copies.instances.map(i => i.service)];
  const control = engine('ps', '-q', '--filter', 'label=com.docker.compose.service=web');
  engine('exec', control, 'python', 'manage.py', 'shell', '-c',
    'from apps.deployments.models import Application; assert len({a.environment["POSTGRES_PASSWORD"] for a in Application.objects.filter(pk__in=' +
    JSON.stringify(ids) + ')}) == 3');
  console.log('OK independent generated PostgreSQL credentials');
  await lifecycle(id, 'deploy');
  const service = 'services/' + id + '/';
  const task = await until('database replica', async () => (await api(service + 'terminal/')).replicas[0]?.id);
  const terminal = async command => {
    const reply = await api(service + 'terminal/', { task, command });
    assert.equal(reply.exit_code, 0);
    return reply.output.trim();
  };
  const files = await api(service + 'files/', { action: 'list', path: '/', task });
  assert.ok(files.entries.some(item => item.name === 'etc'));
  const preview = await api(service + 'files/', { action: 'preview', path: '/etc/hosts', task });
  assert.match(preview.text, /localhost/);
  const sql = (database, query) => terminal('psql -U bumblecd -d ' + database + ' -Atc "' + query + '"');
  await sql('bumblecd', 'CREATE TABLE probe (id int PRIMARY KEY); INSERT INTO probe VALUES (42)');
  const metadata = await api(service + 'manage/');
  assert.equal(metadata.manager, 'sql');
  const query = (action, input = {}) => api(service + 'manage/sql/', { action, database: 'bumblecd', table: 'probe', ...input });
  const sample = await query('rows');
  assert.deepEqual(sample.primary, ['id']);
  assert.equal(sample.rows[0].id, 42);
  await query('insert', { values: '{"id":91}' });
  await query('delete', { identity: '{"id":91}', confirm: 'pg-' + run });
  assert.equal((await query('rows')).rows.length, 1);
  console.log('OK managed PostgreSQL over the private overlay');
  for (const provider of providers) await storageBackup(env, id, sql, provider);
  const source = await backup(id, 'backup');
  assert.ok(source.size > 0);
  assert.equal((await page.request.get(source.download)).status(), 200);
  await sql('bumblecd', 'INSERT INTO probe VALUES (7)');
  await backup(id, 'restore', { target: 'recovered', source: source.id });
  assert.equal(await sql('recovered', 'SELECT sum(id) FROM probe'), '42');
  assert.equal(await sql('bumblecd', 'SELECT sum(id) FROM probe'), '49');
  await page.goto('/apps/' + id + '/backups/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/backup/i);
  console.log('OK restored data, original unchanged, files and terminal');
  await lifecycle(id, 'stop');
}

async function jobsTest(env, registry) {
  await cacheImage('alpine:3.22', workers);
  const slug = 'jobs-' + run;
  const created = await api('panels/environments/' + env + '/new/registry/', {
    slug, connection: String(registry.id), image: 'alpine:3.22',
    container_command: 'sleep 1800', port: '80', replicas: '1', node_role: 'worker',
    'mounts-TOTAL_FORMS': '0', 'mounts-INITIAL_FORMS': '0',
  });
  const id = created.url.split('/')[2];
  const service = 'bumblecd-service-' + id + '-' + slug;
  const path = 'services/' + id + '/jobs/';
  const submit = (name, command, schedule = '') =>
    api(path, { action: 'create', name, command, schedule, timeout: 120 });
  const start = async job => (await api(path, { action: 'run', id: job.id, revision: 1 })).run;
  const wait = (number, state) => until('job #' + number + ' ' + state, async () => {
    const row = (await api(path)).runs.find(item => item.id === number);
    if (row?.finished_at && row.state !== state) throw new Error(row.state + ' ' + row.message);
    return row?.state === state && row;
  });
  await lifecycle(id, 'deploy');
  try {
    const task = engine('service', 'ps', '-q', service);
    const ok = await start(await submit('report', 'echo report-ready'));
    assert.equal((await wait(ok, 'succeeded')).exit_code, 0);
    assert.match((await api(path + ok + '/')).output, /report-ready/);
    const failed = await start(await submit('failure', 'exit 17'));
    assert.equal((await wait(failed, 'failed')).exit_code, 17);
    const slow = await start(await submit('slow', 'sleep 90'));
    await wait(slow, 'running');
    const active = engine('service', 'ls', '--filter', 'name=bumblecd-job-', '-q');
    const { Mode, TaskTemplate, Labels } = JSON.parse(engine('service', 'inspect', active))[0].Spec;
    assert.equal(Mode.ReplicatedJob.TotalCompletions, 1);
    assert.equal(Mode.ReplicatedJob.MaxConcurrent, 1);
    assert.equal(TaskTemplate.RestartPolicy.Condition, 'none');
    assert.equal(Labels['traefik.enable'], 'false');
    await api(path, { action: 'cancel', id: slow });
    await wait(slow, 'cancelled');
    const cron = await submit('scheduled', 'echo scheduled', '* * * * *');
    const scheduled = await until('UTC scheduled job', async () =>
      (await api(path)).runs.find(row => row.job_id === cron.id && row.scheduled_for));
    await api(path, { action: 'pause', revision: 1, id: cron.id });
    await wait(scheduled.id, 'succeeded');
    assert.equal(engine('service', 'ps', '-q', service), task);
    assert.equal(engine('service', 'ls', '--filter', 'name=bumblecd-job-', '-q'), '');
    console.log('OK completed jobs removed, original service task unchanged');
  } finally {
    await lifecycle(id, 'stop');
  }
}

async function scalingTest(env, registry) {
  const created = await api('panels/environments/' + env + '/new/registry/', {
    slug: 'scale-' + run, connection: String(registry.id), image: 'traefik/whoami:v1.11',
    port: '80', replicas: '1', node_role: 'worker', memory_mb: '32', cpu_millicores: '250',
    max_per_node: '1', 'mounts-TOTAL_FORMS': '0', 'mounts-INITIAL_FORMS': '0',
  });
  const id = created.url.split('/')[2];
  const path = 'services/' + id + '/';
  const hostname = 'scale-' + run + '.example.org';
  await lifecycle(id, 'deploy');
  try {
    await api('panels/' + path + 'domains/', { hostname });
    await waitForDeployment(id, (await api(path)).latest_deployment.id);
    await route(hostname);
    await until('node statistics from both workers', async () => {
      const { nodes } = await api('monitoring/');
      return nodes.filter(node => node.memory_total > 0 && node.state === 'ready').length === 3;
    });
    await until('per-replica memory statistics', async () =>
      (await api(path + 'monitoring/')).replicas.some(row => row.memory > 0));
    const configure = async (memory) => {
      const { revision } = await api(path + 'scaling/');
      await api(path + 'scaling/', { revision, automatic: true, minimum: 1, maximum: 2,
        cpu: null, memory, stabilization: 60, step: 1, interval: 30 });
    };
    await configure(1);
    await until('automatic scale up across both workers', async () => (await api(path)).live.running === 2);
    await until('HTTP traffic and two measured replicas', async () => {
      await route(hostname);
      const { replicas, history } = await api(path + 'monitoring/');
      return replicas.length === 2 && replicas.every(row => row.cpu != null) &&
        history.some(row => row.requests > 0 && row.latency != null);
    });
    await configure(95);
    await until('automatic scale down after stabilization', async () => (await api(path)).live.running === 1, 210000);
    const { events } = await api(path + 'scaling/');
    assert.equal(events.filter(e => e.code === 'scaling.automatic').length, 2);
    await route(hostname);
  } finally {
    await lifecycle(id, 'stop');
  }
}

async function operationsTest(env, registry) {
  await cacheImage('alpine:3.22', [manager, ...workers]);
  await cacheImage('traefik/whoami:v1.11', [manager]);
  const operations = data => api('operations/', data);
  const node = engine('info', '--format', '{{.Swarm.NodeID}}');
  const name = 'test-' + run;
  const host = name + '.example.org';
  const volume = async () => (await operations()).volumes.find(item => item.name === name);
  const waitVolume = () => until('volume available', async () => {
    const v = await volume();
    if (v.state === 'failed') throw new Error('Storage task failed');
    return v.state === 'available' && v;
  });
  const sources = () => engine('volume', 'ls', '--filter', 'label=bumblecd.volume', '-q').split('\n').filter(Boolean);
  const previous = new Set(sources());
  await operations({ section: 'volumes', action: 'create', name, node, driver: 'local' });
  let disk = await waitVolume();
  const created = sources().filter(v => !previous.has(v));
  assert.equal(created.length, 1);
  const [source] = created;
  engine('run', '--rm', '--network', 'none', '-v', source + ':/data', 'alpine:3.22',
    'sh', '-c', 'echo ' + run + ' > /data/proof');
  await operations({ section: 'volumes', action: 'snapshot', id: disk.id, generation: disk.generation });
  disk = await waitVolume();
  assert.ok(disk.archives[0].size > 0);
  await operations({ section: 'volumes', action: 'restore', id: disk.id, generation: disk.generation,
    archive: disk.archives[0].id, name: name + '-clone', node });
  await waitVolume();
  assert.ok((await operations()).volumes.some(item => item.name === name + '-clone'));
  const clones = sources().filter(v => !previous.has(v) && v !== source);
  assert.equal(clones.length, 1);
  assert.equal(engine('run', '--rm', '--network', 'none', '-v', clones[0] + ':/data:ro',
    'alpine:3.22', 'cat', '/data/proof'), run);
  console.log('OK snapshot restored original file to independent volume');
  const yaml = ['apiVersion: bumblecd.io/v1', 'kind: Stack', 'metadata:', '  name: ' + name,
    'services:', '  web:', '    image: traefik/whoami:v1.11', '    registry: ' + registry.id,
    '    port: 80', '    health: {readiness: {path: /}}', '    domains: [' + host + ']', '  queue:', '    image: alpine:3.22',
    '    registry: ' + registry.id, '    command: [sleep, "600"]'].join('\n');
  await operations({ section: 'stacks', action: 'plan', scope: env, yaml });
  const stack = async () => (await operations()).stacks.find(s => s.name === name);
  const { plan } = await stack();
  await operations({ section: 'stacks', action: 'apply', id: plan });
  const { deployments } = await stack();
  assert.equal(deployments.length, 2);
  for (const job of deployments) await waitForDeployment(job.application_id, job.id);
  await route(host);
  const service = Math.min(...deployments.map(j => j.application_id));
  const variable = 'TOKEN_' + run;
  await operations({ section: 'settings', action: 'create', name: variable, scope: 'environment:' + env,
    value: 'qa-' + run, secret: true });
  const item = (await operations()).settings.find(s => s.name === variable);
  assert.equal(item.value, undefined);
  await operations({ section: 'settings', action: 'bind', id: item.id, version: item.versions[0].id,
    service, target: '/run/secrets/test' });
  await operations({ section: 'rollouts', action: 'start', service, threshold: 10 });
  const stage = async () => (await operations()).rollouts.find(r => r.application_id === service);
  const row = await until('healthy candidate', async () => {
    const current = await stage();
    if (current.finished) throw new Error(current.message);
    return current.state === 'ready' && current;
  });
  await operations({ section: 'rollouts', action: 'traffic', id: row.id, weight: 50 });
  await until('weighted canary', async () => {
    const current = await stage();
    if (current.finished) throw new Error(current.message);
    return current.weight === 50;
  });
  const hosts = new Set();
  await until('both revisions serve real traffic', async () => {
    const body = docker('exec', manager, 'wget', '-qO-', '-T', '5', '--header', 'Host: ' + host, 'http://127.0.0.1:8880/');
    hosts.add(body.match(/Hostname: (.+)/)?.[1]);
    return hosts.size === 2 && !hosts.has(undefined);
  }, 45000);
  await operations({ section: 'rollouts', action: 'promote', id: row.id });
  await until('blue-green promotion', async () => {
    const current = await stage();
    if (current.finished && current.state !== 'promoted') throw new Error(current.message);
    return current.finished;
  });
  await route(host);
  const live = JSON.parse(engine('service', 'inspect', 'bumblecd-service-' + service + '-web'))[0];
  assert.ok(live.Spec.TaskTemplate.ContainerSpec.Secrets.some(s => s.File.Name === '/run/secrets/test'));
  const global = await api('panels/environments/' + env + '/new/registry/', {
    slug: 'global-' + run, connection: String(registry.id), image: 'alpine:3.22',
    container_command: 'sleep 600', port: '80', replicas: '1', global_mode: 'on', node_role: 'worker',
    'mounts-TOTAL_FORMS': '0', 'mounts-INITIAL_FORMS': '0',
  });
  const id = global.url.split('/')[2];
  await lifecycle(id, 'deploy');
  const globalName = 'bumblecd-service-' + id + '-global-' + run;
  assert.equal(engine('service', 'ps', '-q', '--filter', 'desired-state=running', globalName).split('\n').length, 2);
  await lifecycle(id, 'stop');
  for (const job of deployments) await lifecycle(job.application_id, 'stop');
  console.log('OK volume restore, Stack, shared file, canary promotion and global workload');
}

async function runLab() {
  await page.goto('/login/');
  await page.locator('[name=username]').fill('admin');
  await page.locator('[name=password]').fill(docker('exec', manager, 'cat', '/var/lib/bumblecd-lab/admin-password'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  csrf = await page.evaluate(() => JSON.parse(document.getElementById('bumblecd-bootstrap').textContent).csrf);
  const cluster = await api('cluster/');
  assert.equal(cluster.nodes.filter(node => node.state === 'ready').length, 3);
  const project = await api('projects/', { name: 'Lab ' + run });
  const [workspace] = await api('projects/' + project.url.split('/')[3] + '/');
  const env = workspace.environments.find(item => item.name === 'Testing').id;
  console.log('OK lab project', project.url, 'Testing', env);
  const registry = (await api('registries/')).find(item => item.host === 'docker.io') ||
    await api('registries/', { name: 'Lab Docker Hub', host: 'docker.io' });
  if (process.argv.includes('--ops-only')) {
    await operationsTest(env, registry);
    assert.deepEqual(errors, []);
    return;
  }
  if (process.argv.includes('--jobs-only')) {
    await jobsTest(env, registry);
    assert.deepEqual(errors, []);
    return;
  }
  if (process.argv.includes('--scaling-only')) {
    await scalingTest(env, registry);
    assert.deepEqual(errors, []);
    return;
  }
  if (process.argv.includes('--storage-only')) {
    const provider = process.argv[process.argv.indexOf('--storage-only') + 1];
    if (provider) assert.ok(['garage', 'silo'].includes(provider), 'Expected garage or silo');
    await database(env, provider ? [provider] : undefined);
    assert.deepEqual(errors, []);
    return;
  }
  if (process.argv.includes('--replica-failure')) {
    await replicaFailure(env, registry);
    return;
  }
  const servers = await api('servers/');
  for (const [index, worker] of workers.entries()) {
    const url = 'servers/' + servers.find(row => row.name === worker).id + '/labels/';
    const { labels } = await api(url);
    await api(url, { previous: labels, labels: 'workload=web, zone=z' + index });
  }
  const created = await api('panels/environments/' + env + '/new/registry/', {
    node_role: 'worker', required_labels: 'workload=web', spread_by: 'zone',
    reserve_cpu_millicores: '25', reserve_memory_mb: '16',
    slug: 'web-' + run, connection: String(registry.id), image: 'traefik/whoami:v1.11', port: '80', replicas: '2',
    'mounts-TOTAL_FORMS': '1', 'mounts-INITIAL_FORMS': '0', 'mounts-0-type': 'volume',
    'mounts-0-name': 'cache', 'mounts-0-target': '/stack-cache',
  });
  const id = created.url.split('/')[2];
  await lifecycle(id, 'deploy');
  const service = 'services/' + id + '/';
  const { policy, services } = await api('environments/' + env + '/');
  assert.ok(policy.private);
  assert.equal(services[0].discovery, 'web-' + run);
  const spec = JSON.parse(engine('service', 'inspect', 'bumblecd-service-' + id + '-web-' + run))[0].Spec.TaskTemplate;
  assert.equal(spec.Resources.Reservations.NanoCPUs, 25000000);
  assert.equal(spec.Resources.Reservations.MemoryBytes, 16 * 1024 ** 2);
  assert.ok(spec.Placement.Constraints.includes('node.labels.workload == web'));
  assert.equal(spec.Placement.Preferences[0].Spread.SpreadDescriptor, 'node.labels.zone');
  await cacheImage('alpine:3.22', [manager, ...workers]);
  const probe = (...args) => engine('run', '--rm', '--network', policy.network, 'alpine:3.22', ...args);
  assert.match(probe('wget', '-qO-', '-T', '5', 'http://web-' + run + '/'), /Hostname:/);
  console.log('OK private DNS, reservations and placement');
  const hosts = ['qa-' + run + '.example.org', 'www.qa-' + run + '.example.org'];
  for (const hostname of hosts) {
    await api('panels/' + service + 'domains/', { hostname });
    await waitForDeployment(id, (await api(service)).latest_deployment.id);
  }
  await route(hosts[0]);
  await route(hosts[1]);
  if (!process.argv.includes('--recovery-only')) await stackDeployment(id, env);
  await route(hosts[0]);
  await route('unregistered-' + run + '.example.org', false);
  await page.goto('/apps/' + id + '/');
  for (const host of hosts) await expect(page.getByRole('link', { name: 'Open ' + host })).toBeVisible();
  const second = workspace.environments.find(item => item.name === 'Staging').id;
  await replicaFailure(second, registry, policy.network);
  await recovery(id, hosts[0]);
  assert.equal((await api(service)).live.desired, 0);
  // The backup client runs on the lab manager and joins the attachable overlay.
  if (!process.argv.includes('--recovery-only')) {
    await scalingTest(env, registry);
    await jobsTest(env, registry);
    await operationsTest(env, registry);
    await database(env);
  }
  assert.deepEqual(errors, []);
  console.log('Passed the three-node Swarm workflow.');
}

try {
  await withManagerActive(runLab);
} finally {
  await browser.close();
}
