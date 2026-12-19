import { useEffect, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';

import { errorDescription, request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, FormFieldGrid, LoadingState, PageHeader, Section, StatusBadge,
  BumbleCDAlert, BumbleCDButton, BumbleCDCard, BumbleCDCheckbox, BumbleCDGroup, BumbleCDNativeSelect,
  BumbleCDDivider, BumbleCDPasswordInput, BumbleCDSimpleGrid, BumbleCDStack, BumbleCDText, BumbleCDTextarea, BumbleCDTextInput,
} from '@/ui';

const named = z.object({ id: z.number(), name: z.string() });
const dated = z.object({ id: z.number(), created_at: z.string() });
const setting = named.extend({
  scope: z.string(), secret: z.boolean(), versions: dated.array(),
  references: z.object({ id: z.number(), service_id: z.number(), target: z.string() }).array(),
});
const volume = named.extend({
  state: z.string(), driver: z.string(), node: z.string(), service: z.number().nullable(), target: z.string(),
  provisioning: z.boolean(), generation: z.number(), usage: z.number().nullable(), archives: dated.extend({ size: z.number() }).array(),
});
const stack = named.extend({
  scope: z.number(), target: z.string(), plan: z.number().nullable(), applied: z.boolean(), message: z.string(),
  repository: z.string(), revision: z.string(), automatic: z.boolean(), checked: z.string().nullable(),
  preview: z.object({ name: z.string(), image: z.string(), action: z.string(), replicas: z.number(), domains: z.string().array() }).array(),
  deployments: z.object({ id: z.number(), application_id: z.number(), state: z.string() }).array(),
});
const rollout = z.object({
  id: z.number(), application_id: z.number(), baseline_id: z.number(), candidate_id: z.number(),
  state: z.string(), weight: z.number(), requested: z.number(), message: z.string(), finished: z.boolean(),
});
const listing = z.object({
  services: named.array(), projects: named.array(), environments: named.array(),
  connections: named.extend({ kind: z.string(), host: z.string() }).array(),
  nodes: z.object({ id: z.string(), name: z.string() }).array(), drivers: z.string().array(),
  ha: z.boolean(), kubernetes: z.boolean(), settings: setting.array(), volumes: volume.array(),
  stacks: stack.array(), rollouts: rollout.array(),
});
const result = z.object({ message: z.string() });
const tabs = { settings: 'Shared values', volumes: 'Volumes', stacks: 'Stack plans', rollouts: 'Staged deployments' };
type Tab = keyof typeof tabs;
type Data = z.infer<typeof listing>;
type Change = Record<string, unknown>;
type Props = { data: Data; busy: boolean; send: (change: Change, confirm?: string) => void };
type Choice = { id: number | string; name: string };

function Select({ name, label, description, options }: {
  name: string; label: string; description: string; options: Choice[];
}) {
  return <BumbleCDNativeSelect required name={name} label={label} description={description}
    data={[{ value: '', label: options.length ? 'Select…' : 'None available' },
      ...options.map(row => ({ value: String(row.id), label: row.name }))]} />;
}

function Action({ send, busy, change, label, children, confirm }: Pick<Props, 'send' | 'busy'> & {
  change: Change; label: string; children?: ReactNode; confirm?: string;
}) {
  return <form onSubmit={event => {
    event.preventDefault();
    const values: Change = { ...change };
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value !== 'string') continue;
      values[key] = ['service', 'weight', 'connection', 'threshold', 'restore', 'archive'].includes(key)
        ? Number(value) : ['secret', 'deploy', 'automatic'].includes(key) ? true : value;
    }
    send(values, confirm);
  }}>
    <BumbleCDStack gap="md">
      {children}
      <BumbleCDGroup><BumbleCDButton type="submit" variant={['create', 'start', 'apply', 'plan'].includes(String(change.action)) ? 'filled' : 'default'} disabled={busy}>{label}</BumbleCDButton></BumbleCDGroup>
    </BumbleCDStack>
  </form>;
}

function selectService(data: Data) {
  return <Select label="Service" description="Choose a Git or image service." name="service" options={data.services} />;
}

function Redeploy() {
  return <BumbleCDCheckbox name="deploy" label="Redeploy affected services now" />;
}

function Settings({ data, ...actions }: Props) {
  const scopes = [{ id: 'global', name: 'All projects' },
    ...data.projects.map(row => ({ id: 'project:' + row.id, name: row.name })),
    ...data.environments.map(row => ({ id: 'environment:' + row.id, name: row.name }))];
  const value = <BumbleCDPasswordInput required autoComplete="new-password" name="value" placeholder="Enter a new value" label="Value" description="Encrypted and hidden after saving." />;
  return <>
    <Section title="Share a value" hint="Only services you connect can use this value. Each rotation creates a version.">
      <BumbleCDCard><Action {...actions} change={{ action: 'create' }} label="Save value">
        <FormFieldGrid>
          <BumbleCDTextInput name="name" placeholder="API_TOKEN" label="Name" description="Use a key such as API_TOKEN." required />
          <Select name="scope" label="Scope" description="Limit which services can connect." options={scopes} />
          {value}
        </FormFieldGrid>
        <BumbleCDCheckbox name="secret" label="Mark as a secret" defaultChecked />
      </Action></BumbleCDCard>
    </Section>
    {data.settings.map(item => {
      const [current, ...history] = item.versions;
      if (!current) return null;
      const base = { id: item.id, version: current.id };
      return <Section key={item.id} title={item.name} hint={(item.secret ? 'Secret' : 'Configuration') + ' · ' +
        scopes.find(s => s.id === item.scope)?.name + ' · Updated ' + new Date(current.created_at).toLocaleString()}>
        <BumbleCDCard><BumbleCDStack gap="lg">
          {item.references.map(ref => <BumbleCDGroup key={ref.id} justify="space-between">
            <BumbleCDText size="sm">{data.services.find(a => a.id === ref.service_id)?.name} · {ref.target}</BumbleCDText>
            <Action {...actions} label="Disconnect" change={{ ...base, action: 'unbind', reference: ref.id }} confirm="Remove this reference on the next deployment?" />
          </BumbleCDGroup>)}
          <BumbleCDDivider />
          <BumbleCDText fw={600} size="sm">New service connection</BumbleCDText>
          <Action {...actions} change={{ ...base, action: 'bind' }} label="Connect service">
            <FormFieldGrid>
              {selectService(data)}
              <BumbleCDTextInput name="target" required label="Variable or file" description="Enter a key or a path under /run/secrets/." defaultValue={item.name} />
            </FormFieldGrid>
            <Redeploy />
          </Action>
          <BumbleCDDivider />
          <BumbleCDText fw={600} size="sm">Value rotation</BumbleCDText>
          <Action {...actions} change={{ ...base, action: 'rotate' }} label="Rotate value">
            <FormFieldGrid>{value}</FormFieldGrid><Redeploy />
          </Action>
          {!!history.length && <Action {...actions} change={{ ...base, action: 'restore' }} label="Restore version" confirm="Make this version current?">
            <FormFieldGrid><Select name="restore" label="Previous version" description="Restore as a new revision."
              options={history.map(v => ({ id: v.id, name: '#' + v.id + ' · ' + new Date(v.created_at).toLocaleString() }))} /></FormFieldGrid>
            <Redeploy />
          </Action>}
          {!item.references.length && <Action {...actions} change={{ ...base, action: 'delete' }} label="Delete value"
            confirm="Delete all versions of this value? Deployment history remains available." />}
        </BumbleCDStack></BumbleCDCard>
      </Section>;
    })}
  </>;
}

function Volumes({ data, ...actions }: Props) {
  const node = <Select name="node" label="Node" description="Select a ready Swarm node." options={data.nodes} />;
  const name = <BumbleCDTextInput required name="name" placeholder="uploads" label="Volume name" description="Use lowercase letters, numbers and hyphens." />;
  return <>
    <Section title="Create a persistent volume" hint="Volumes created here stay on their node when you remove a service. Stop the service before changing attachments.">
      <BumbleCDCard><Action {...actions} label="Create volume" change={{ action: 'create' }}>
        <FormFieldGrid>{name}{node}
          <Select name="driver" label="Driver" description="Installed on the selected node." options={data.drivers.map(id => ({ id, name: id }))} />
        </FormFieldGrid>
      </Action></BumbleCDCard>
    </Section>
    {data.volumes.map(v => {
      const base = { id: v.id, generation: v.generation };
      return <Section key={v.id} title={v.name} hint={[data.nodes.find(n => n.id === v.node)?.name ?? v.node,
        v.driver, v.usage === null ? 'Usage unknown' : v.usage.toLocaleString() + ' bytes'].join(' · ')}>
        <BumbleCDCard><BumbleCDStack gap="lg">
          <BumbleCDGroup><StatusBadge state={v.state} />
            {!!v.service && <BumbleCDText size="sm">{data.services.find(s => s.id === v.service)?.name} · {v.target}</BumbleCDText>}
          </BumbleCDGroup>
          {v.state === 'failed' && v.provisioning && <Action {...actions} label="Retry provisioning" change={{ ...base, action: 'retry' }} />}
          {['available', 'failed'].includes(v.state) && !v.provisioning && <>
            <BumbleCDGroup>
              <Action {...actions} label="Measure usage" change={{ ...base, action: 'measure' }} />
              <Action {...actions} label="Create snapshot" change={{ ...base, action: 'snapshot' }} />
              {!!v.service && <Action {...actions} label="Detach" change={{ ...base, action: 'detach' }} confirm="Detach this volume and retain its data?" />}
            </BumbleCDGroup>
            {!v.service && <Action {...actions} change={{ ...base, action: 'attach' }} label="Attach volume">
              <FormFieldGrid>{selectService(data)}
                <BumbleCDTextInput required name="target" label="Mount path" description="Absolute directory in the container." placeholder="/data" />
              </FormFieldGrid>
            </Action>}
            {!!v.archives.length && <Action {...actions} change={{ ...base, action: 'restore' }} label="Restore to new volume">
              <FormFieldGrid>{name}{node}<Select name="archive" label="Snapshot" description="Verified before copying."
                options={v.archives.map(a => ({ id: a.id, name: new Date(a.created_at).toLocaleString() + ' · ' + a.size + ' bytes' }))} /></FormFieldGrid>
            </Action>}
            <Action {...actions} change={{ ...base, action: 'migrate' }} label="Move to node" confirm="Copy the data to the new node and keep the original volume under the specified name?">
              <FormFieldGrid>
                <BumbleCDTextInput required name="name" label="Retained copy name" description="Keep the original data under this name." />
                {node}
              </FormFieldGrid>
            </Action>
          </>}
        </BumbleCDStack></BumbleCDCard>
      </Section>;
    })}
  </>;
}

const example = 'apiVersion: bumblecd.io/v1\nkind: Stack\nmetadata:\n  name: storefront\nservices:\n  web:\n    image: nginx:alpine\n    port: 80\n    replicas: 2';

function Stacks({ data, ...actions }: Props) {
  const environment = <Select label="Environment" name="scope" description="Destination for the whole Stack." options={data.environments} />;
  const registries = data.connections.filter(c => c.kind === 'registry').map(c => c.name + ' #' + c.id);
  return <>
    <Section title="Plan a Stack" hint="Review changes before deployment. Removing a service from the YAML retains it in BumbleCD.">
      <BumbleCDCard><Action {...actions} label="Generate plan" change={{ action: 'plan' }}>
        <FormFieldGrid>{environment}
          <BumbleCDNativeSelect name="target" label="Target" description="Kubernetes supports internal image services." data={[
            { value: 'swarm', label: 'Docker Swarm' }, ...(data.kubernetes ? [{ value: 'kubernetes', label: 'Kubernetes' }] : []),
          ]} />
        </FormFieldGrid>
        <BumbleCDTextarea name="yaml" required label="bumblecd.yaml" autosize minRows={9} maxRows={24} defaultValue={example} spellCheck={false}
          description={registries.length ? 'Registry IDs · ' + registries.join(', ') : 'Add a container registry before deploying Swarm images.'} />
      </Action></BumbleCDCard>
    </Section>
    {data.stacks.map(s => <Section key={s.id} title={s.name} hint={[data.environments.find(e => e.id === s.scope)?.name, s.target].join(' · ')}>
      <BumbleCDCard><BumbleCDStack gap="md">
        <BumbleCDGroup>
          <StatusBadge state={s.applied ? 'applied' : s.plan ? 'pending' : 'waiting'} />
          <BumbleCDText size="sm" fw={600}>{s.message}</BumbleCDText>
        </BumbleCDGroup>
        {s.repository && <BumbleCDText size="sm">{s.repository} · {s.revision.slice(0, 8)} · {s.automatic ? 'Automatic' : 'Approval required'}</BumbleCDText>}
        {s.preview.map(row => <BumbleCDGroup key={row.name} justify="space-between">
          <BumbleCDText size="sm" fw={600}>{row.name}</BumbleCDText>
          <BumbleCDText size="sm">{row.image} · {row.replicas} replicas {row.domains.join(', ')}</BumbleCDText>
          <StatusBadge state={row.action} />
        </BumbleCDGroup>)}
        <BumbleCDGroup>
          {s.deployments.map(job => <BumbleCDButton key={job.id} component="a" variant="default"
            href={'/apps/' + job.application_id + '/deployments/' + job.id + '/'}>#{job.id} · {job.state}</BumbleCDButton>)}
          {s.plan && !s.applied && <Action {...actions} label="Apply plan" change={{ action: 'apply', id: s.plan }} confirm="Deploy the services in this plan?" />}
          {s.repository && <Action {...actions} label="Disconnect Git" change={{ action: 'disconnect', id: s.id }} confirm="Stop watching this repository and retain all services?" />}
        </BumbleCDGroup>
      </BumbleCDStack></BumbleCDCard>
    </Section>)}
    <Section title="Git sync" hint="BumbleCD checks bumblecd.yaml at the repository root every minute. Only connect trusted repositories.">
      <BumbleCDCard><Action {...actions} label="Connect repository" change={{ action: 'connect' }}>
        <FormFieldGrid>
          {environment}
          <BumbleCDTextInput name="name" placeholder="storefront" label="Stack name" description="Match metadata.name in the manifest." required />
          <Select name="connection" label="Git connection" description="Must match the repository host." options={data.connections.filter(c => c.kind === 'git')} />
          <BumbleCDTextInput name="repository" placeholder="https://github.com/team/infra.git" label="Repository" description="HTTPS URL ending in .git." required />
          <BumbleCDTextInput name="branch" label="Branch" description="Watch this branch for new commits." defaultValue="main" required />
        </FormFieldGrid>
        <BumbleCDCheckbox name="automatic" label="Deploy every valid revision without approval" />
      </Action></BumbleCDCard>
    </Section>
  </>;
}

function Rollouts({ data, ...actions }: Props) {
  return <>
    <Section title="Stage a revision" hint="Save the service configuration first. A healthy candidate starts with no public traffic. Use a small percentage for a canary or promote directly for blue-green.">
      <BumbleCDCard><Action {...actions} label="Stage revision" change={{ action: 'start' }}>
        <FormFieldGrid>{selectService(data)}
          <BumbleCDTextInput name="threshold" type="number" required min={1} max={100} defaultValue="5" label="HTTP error threshold (%)"
            description="Withdraw on 5xx errors after at least 10 requests." />
        </FormFieldGrid>
      </Action></BumbleCDCard>
    </Section>
    {data.rollouts.map(row => <Section key={row.id} title={data.services.find(s => s.id === row.application_id)?.name ?? 'Service'}
      hint={'Stable #' + row.baseline_id + ' · Candidate #' + row.candidate_id}>
      <BumbleCDCard><BumbleCDStack gap="md">
        <BumbleCDGroup><StatusBadge state={row.state} /><BumbleCDText size="sm">{row.message}</BumbleCDText></BumbleCDGroup>
        {row.state === 'ready' && <Action {...actions} label="Shift traffic" change={{ action: 'traffic', id: row.id }}>
          <FormFieldGrid>
            <BumbleCDNativeSelect name="weight" key={row.requested} defaultValue={String(row.requested)} label="Candidate traffic"
              description={'Currently receiving ' + row.weight + '% of requests.'}
              data={[0, 5, 10, 25, 50, 100].map(n => ({ label: n + '%', value: String(n) }))} />
          </FormFieldGrid>
        </Action>}
        {!row.finished && <BumbleCDGroup>
          {row.state === 'ready' && <Action {...actions} label="Promote" change={{ action: 'promote', id: row.id }} confirm="Switch all traffic and deploy this candidate as the stable revision?" />}
          {['ready', 'checking', 'pending'].includes(row.state) && <Action {...actions} label="Withdraw" change={{ action: 'abort', id: row.id }} confirm="Return traffic to the stable revision and remove the candidate?" />}
        </BumbleCDGroup>}
      </BumbleCDStack></BumbleCDCard>
    </Section>)}
  </>;
}

const pages = { settings: Settings, volumes: Volumes, stacks: Stacks, rollouts: Rollouts };

export default function Operations({ bootstrap }: { bootstrap: Bootstrap }) {
  const [params, setParams] = useSearchParams();
  const tab = (Object.keys(tabs) as Tab[]).find(key => key === params.get('tab')) ?? 'settings';
  const Current = pages[tab];
  const { data, loading, error, reload, refreshing } = useResource('operations/', listing);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ error: false, text: '' });
  const [pending, setPending] = useState<{ change: Change; confirm: string }>();
  const [reset, setReset] = useState(0);
  const watching = (tab === 'volumes' && data?.volumes.some(v => !['available', 'failed'].includes(v.state)))
    || (tab === 'rollouts' && data?.rollouts.some(row => !row.finished))
    || (tab === 'stacks' && data?.stacks.some(s => s.repository
      || s.deployments.some(job => ['queued', 'running', 'converging'].includes(job.state))));
  useEffect(() => {
    if (!watching || busy || pending || refreshing || error) return;
    const timer = window.setTimeout(reload, 5000);
    return () => window.clearTimeout(timer);
  }, [watching, busy, pending, refreshing, error, reload]);
  async function send(change: Change, confirm?: string) {
    if (confirm) return setPending({ change, confirm });
    setBusy(true);
    setNotice({ error: false, text: '' });
    try {
      const response = await request('operations/', result, undefined, { body: { ...change, section: tab }, csrf: bootstrap.csrf });
      setNotice({ error: false, text: response.message });
      setReset(previous => previous + 1);
      reload();
    } catch (cause) {
      setNotice({ error: true, text: cause instanceof Error ? cause.message : 'Operation failed.' });
    } finally {
      setBusy(false);
      setPending(undefined);
    }
  }
  if (error) return <ErrorState description={errorDescription(error)} onRetry={reload} />;
  if (loading || !data) return <LoadingState />;
  return <BumbleCDStack gap="lg">
    <PageHeader title="Operations" eyebrow={data.ha ? 'High availability' : 'Control plane'}
      actions={<BumbleCDButton variant="default" leftSection={<RefreshCw size={15} />} loading={refreshing} onClick={reload}>Refresh</BumbleCDButton>} />
    <BumbleCDSimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
      {(Object.keys(tabs) as Tab[]).map(key => <BumbleCDButton key={key} px="xs" variant={key === tab ? 'filled' : 'default'}
        aria-pressed={key === tab} disabled={busy} onClick={() => { setParams({ tab: key }); setNotice({ error: false, text: '' }); }}>{tabs[key]}</BumbleCDButton>)}
    </BumbleCDSimpleGrid>
    {notice.text && <BumbleCDAlert color={notice.error ? 'red' : 'green'}>{notice.text}</BumbleCDAlert>}
    <Current key={reset} data={data} busy={busy} send={send} />
    {pending && <ConfirmDialog opened title="Confirm operation" description={pending.confirm} confirmLabel="Confirm"
      busy={busy} onClose={() => setPending(undefined)} onConfirm={() => send(pending.change)} />}
  </BumbleCDStack>;
}
