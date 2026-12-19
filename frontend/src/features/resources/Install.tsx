import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { z } from 'zod';
import { ProbeEditor, type Probes } from '@/features/management/ProbeEditor';
import styles from './Install.module.css';
import { catalogSchema } from '@/features/projects/Catalog';
import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, LoadingState, PageHeader, BumbleCDAccordion, BumbleCDAlert, BumbleCDButton, BumbleCDCard,
  BumbleCDGroup, BumbleCDNativeSelect, BumbleCDPasswordInput, BumbleCDSimpleGrid, BumbleCDStack, BumbleCDText,
  BumbleCDTextarea, BumbleCDTextInput,
} from '@/ui';

const response = z.object({ id: z.number(), job: z.number() });
const databases = z.object({ rows: z.array(z.object({ name: z.string() })) });
const config = z.object({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens.').max(40),
  node: z.string().min(1, 'Select a ready storage node.'),
});
type Fields = Record<string, string>;

export default function Install({ bootstrap }: { bootstrap: Bootstrap }) {
  const { template } = useParams();
  const base = 'environments/' + bootstrap.id + '/';
  const { data, error, loading, reload } = useResource(base + 'catalog/', catalogSchema);
  const item = data?.templates.find(t => t.key === template);
  const navigate = useNavigate();
  const [probes, setProbes] = useState<Probes>();
  const [values, setValues] = useState<Fields>({});
  const [names, setNames] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  if (loading) return <LoadingState label="Loading template" rows={3} />;
  if (error || !item || !data) return <ErrorState title="Template unavailable" description={error?.message ?? 'Select a resource in this environment.'} onRetry={reload} />;
  const db = item.category === 'Databases';
  const sqlite = item.databases.includes('sqlite');
  const options = data.dependencies.filter(d => item.databases.includes(d.engine));
  const fields: Fields = { slug: item.key, node: data.nodes[0]?.id ?? '', dependency: '', healthcheck: item.health,
    health_interval: '15', health_timeout: '5', health_retries: '3', ...values };
  const patch = (change: Fields) => setValues(old => ({ ...old, ...change }));
  const bind = (key: string) => ({ value: fields[key] ?? '', onChange: (e: { currentTarget: { value: string } }) => patch({ [key]: e.currentTarget.value }) });
  const section = (title: string, children: ReactNode) => (
    <BumbleCDAccordion.Item value={title}>
      <BumbleCDAccordion.Control>{title}</BumbleCDAccordion.Control>
      <BumbleCDAccordion.Panel><BumbleCDSimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>{children}</BumbleCDSimpleGrid></BumbleCDAccordion.Panel>
    </BumbleCDAccordion.Item>
  );

  async function changeDatabase(id: string) {
    patch({ dependency: id, database: '', username: '', password: '' });
    setNames([]);
    if (!id) return;
    setPending(true);
    try {
      const result = await request('services/' + id + '/manage/sql/', databases, undefined, { body: { action: 'databases' }, csrf: bootstrap.csrf });
      setNames(result.rows.map(row => row.name).filter(n => !['mysql', 'sys', 'performance_schema', 'information_schema', 'postgres'].includes(n)));
    } catch {
      // A member may be allowed to use a known database without inspecting the whole server.
      setNames([]);
    } finally { setPending(false); }
  }

  async function submit() {
    if (!item || pending) return;
    const parsed = config.safeParse(fields);
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? 'Review the form.');
    if (item.databases.length && !sqlite && !fields.dependency) return setProblem('Select an existing compatible database.');
    setProblem('');
    setPending(true);
    try {
      const body = { probes, ...Object.fromEntries(Object.entries(fields).filter(([k]) => !item.settings.includes(k))), template, dependency: fields.dependency || null, cpu_millicores: fields.cpu_millicores || null,
        memory_mb: fields.memory_mb || null, reserve_cpu_millicores: fields.reserve_cpu_millicores || null,
        reserve_memory_mb: fields.reserve_memory_mb || null, settings: Object.fromEntries(item.settings.map(key => [key, fields[key] ?? ''])) };
      const created = await request(base + 'install/', response, undefined, { body, csrf: bootstrap.csrf });
      await navigate('/apps/' + created.id + '/deployments/' + created.job + '/');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Installation failed.');
    } finally { setPending(false); }
  }

  return <BumbleCDStack gap="lg">
    <PageHeader eyebrow={data.project + ' / ' + data.name} title={'Configure ' + item.name} description={item.description} />
    {!data.nodes.length && <BumbleCDAlert color="yellow">Connect a ready Swarm node before installing this resource.</BumbleCDAlert>}
    <BumbleCDCard withBorder>
      <BumbleCDAccordion multiple defaultValue={['Service configuration']}>
        {section('Service configuration', <>
          <BumbleCDTextInput required label="Service name" description="Unique in this environment." {...bind('slug')} />
          <BumbleCDTextInput label="Container image" readOnly description="Version supplied by this template." value={item.image} />
          <BumbleCDTextInput label="Container port" readOnly description="Private port used by BumbleCD." value={item.port} />
        </>)}
        {section('Application settings', <>
          {item.settings.map(key => key.includes('PASSWORD')
            ? <BumbleCDPasswordInput key={key} label={key} description="Leave blank to generate a password." {...bind(key)} />
            : <BumbleCDTextInput key={key} label={key} description="Optional application override." {...bind(key)} />)}
          {db && !['redis','valkey','keydb','dragonfly'].includes(item.key) && <>
            <BumbleCDTextInput label="Username" description="Defaults to bumblecd." {...bind('username')} />
            {item.key !== 'mongodb' && <BumbleCDTextInput label="Initial database" description="Defaults to bumblecd." {...bind('database')} />}
          </>}
          {db && <BumbleCDPasswordInput label="Password" description="Generated if empty. Use at least 12 characters." {...bind('password')} />}
          {item.manager === 'storage' && <BumbleCDText size="sm">Management credentials are generated automatically. Create restricted keys under Manage after deployment.</BumbleCDText>}
        </>)}
        {!!item.databases.length && section('Database connection', <>
          <BumbleCDNativeSelect label="Database instance" description="Only compatible instances in this environment." disabled={pending}
            value={fields.dependency} onChange={e => void changeDatabase(e.currentTarget.value)}
            data={[{ label: sqlite ? 'Embedded SQLite' : 'Select an instance', value: '' }, ...options.map(o => ({ label: o.name + ' · ' + o.engine, value: String(o.id) }))]} />
          {!options.length && <BumbleCDButton component={Link} variant="default" to={'/apps/' + base + 'new/templates/' + item.databases.find(n => n !== 'sqlite') + '/'}>Configure a database</BumbleCDButton>}
          {fields.dependency && <>
            {names.length ? <BumbleCDNativeSelect label="Existing database" data={['', ...names]} {...bind('database')} />
              : <BumbleCDTextInput label="Existing database" description="Enter the name of an existing database." {...bind('database')} />}
            <BumbleCDTextInput label="Database account" description="Use a dedicated account with access." autoComplete="off" {...bind('username')} />
            <BumbleCDPasswordInput label="Database password" description="Verified before installation." autoComplete="new-password" {...bind('password')} />
          </>}
        </>)}
        {!db && section('Domains', <BumbleCDTextInput label="Hostname" description="Optional. Point DNS at the manager." placeholder="service.example.org" {...bind('domain')} />)}
        {section('Environment variables', <BumbleCDTextarea className={styles.fullWidth} label="Additional variables" description="One NAME=value per line. Template credentials are managed separately." minRows={4} autosize {...bind('environment')} />)}
        {section('Persistent storage', <>
          <BumbleCDNativeSelect required label="Storage node" description="The writable volume stays on this node." data={data.nodes.map(n => ({ value: n.id, label: n.name }))} {...bind('node')} />
          <BumbleCDTextInput label="Data directory" description="Persistent volume mount inside the container." readOnly value={item.path} />
        </>)}
        {section('Resource limits', <>
          <BumbleCDTextInput label="Memory (MiB)" description="Optional per-container limit." type="number" min={16} {...bind('memory_mb')} />
          <BumbleCDTextInput label="Reserve memory (MiB)" description="Minimum memory on the storage node." type="number" min={6} placeholder="128" {...bind('reserve_memory_mb')} />
          <BumbleCDTextInput label="Reserve CPU (millicores)" description="Reserved CPU on the storage node." type="number" min={1} placeholder="250" {...bind('reserve_cpu_millicores')} />
          <BumbleCDTextInput label="CPU (millicores)" description="1,000 millicores equal one CPU." type="number" min={1} {...bind('cpu_millicores')} />
        </>)}
        {section('Health checks', <>
          <BumbleCDTextInput label="Health check command" description="Exit zero when the container is healthy." {...bind('healthcheck')} />
          <BumbleCDTextInput label="Interval" description="Seconds between checks." type="number" {...bind('health_interval')} />
          <BumbleCDTextInput label="Timeout" description="Seconds allowed per check." type="number" {...bind('health_timeout')} />
          <BumbleCDTextInput label="Retries" description="Failures before marking unhealthy." type="number" {...bind('health_retries')} />
          <BumbleCDStack className={styles.fullWidth}>
            <ProbeEditor value={probes ?? {}} onChange={setProbes} />
          </BumbleCDStack>
        </>)}
      </BumbleCDAccordion>
    </BumbleCDCard>
    {problem && <BumbleCDAlert color="red">{problem}</BumbleCDAlert>}
    <BumbleCDGroup justify="end">
      <BumbleCDButton component={Link} variant="default" to={'/apps/' + base + 'new/'}>Cancel</BumbleCDButton>
      <BumbleCDButton loading={pending} disabled={!data.nodes.length} onClick={() => void submit()}>Install and deploy</BumbleCDButton>
    </BumbleCDGroup>
  </BumbleCDStack>;
}
