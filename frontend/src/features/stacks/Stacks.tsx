import { useEffect, useState } from 'react';
import { Link, useMatch, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { create } from 'zustand';
import { errorDescription, request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, LoadingState, PageHeader, Section, StatusBadge, BumbleCDAccordion, BumbleCDAlert,
  BumbleCDBadge, BumbleCDButton, BumbleCDGroup, BumbleCDPaper, BumbleCDStack, BumbleCDText, BumbleCDTextInput, BumbleCDTitle,
} from '@/ui';
import { details, draft, instances, label, library, problemText, run, saved, type Details } from './contracts';
import { Editor, Members } from './Editor';
import { Wizard } from './Wizard';
import classes from './Stacks.module.css';

type Props = { bootstrap: Bootstrap };
const useLibrary = create(() => ({ search: '' }));
const day = (stamp: string) => new Date(stamp).toLocaleDateString(undefined, { dateStyle: 'medium' });

function Library({ bootstrap }: Props) {
  const { data, error, reload } = useResource('stacks/', library);
  const search = useLibrary(s => s.search);
  if (error) return <ErrorState title="Could not load stacks" description={errorDescription(error)} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading stacks" />;
  const matches = data.stacks.filter(s => [s.name, s.description, s.kind].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <BumbleCDStack gap="xl">
    <PageHeader title="Stacks" eyebrow="Platform" description="Save a service configuration once and use it across projects and environments." />
    <BumbleCDTextInput aria-label="Search stacks" placeholder="Search stacks" maw={420} value={search}
      onChange={e => useLibrary.setState({ search: e.currentTarget.value })} />
    {!matches.length && <BumbleCDPaper withBorder p="lg">
      <BumbleCDStack gap="sm" align="flex-start">
        <BumbleCDTitle order={2} size="lg">{search ? 'No matching stacks' : 'No stacks yet'}</BumbleCDTitle>
        {bootstrap.stackPermissions?.includes('create') && !search && <>
          <BumbleCDText size="sm">Open a service and choose Save as Stack to capture its configuration.</BumbleCDText>
          <BumbleCDButton component={Link} to="/apps/">Browse projects</BumbleCDButton>
        </>}
      </BumbleCDStack>
    </BumbleCDPaper>}
    <BumbleCDStack gap="sm">
      {matches.map(s => <BumbleCDPaper withBorder p="lg" key={s.id}>
        <BumbleCDGroup justify="space-between">
          <BumbleCDStack gap={5}>
            <BumbleCDGroup gap="xs">
              <BumbleCDTitle order={2} size="lg">{s.name}</BumbleCDTitle>
              <BumbleCDBadge variant="default">v{s.version}</BumbleCDBadge>
            </BumbleCDGroup>
            {s.description && <BumbleCDText size="sm">{s.description}</BumbleCDText>}
            <BumbleCDText size="xs">{label(s.kind)} · {s.count} {s.count === 1 ? 'service' : 'services'} · Created by {s.creator} · Updated {day(s.updated)}</BumbleCDText>
          </BumbleCDStack>
          <BumbleCDGroup gap="sm">
            <BumbleCDButton variant="default" component={Link} to={'/stacks/' + s.id + '/'}>View Stack</BumbleCDButton>
            {bootstrap.stackPermissions?.includes('use') && <BumbleCDButton component={Link} to={'/stacks/' + s.id + '/create/'}>Create services</BumbleCDButton>}
          </BumbleCDGroup>
        </BumbleCDGroup>
      </BumbleCDPaper>)}
    </BumbleCDStack>
  </BumbleCDStack>;
}

function Capture({ bootstrap, id }: Props & { id: number }) {
  const { data, error, reload } = useResource('services/' + id + '/stacks/', draft);
  if (error) return <ErrorState title="Could not capture this service" description={errorDescription(error)} onRetry={reload} />;
  return data ? <Editor bootstrap={bootstrap} source={id} {...data} /> : <LoadingState label="Reading configuration" />;
}

function Rows({ rows, showRuns, retry, busy }: {
  rows: z.infer<typeof instances>['instances']; showRuns?: boolean; retry?: (id: number) => void; busy?: boolean;
}) {
  return <BumbleCDStack gap="sm">
    {!rows.length && <BumbleCDText size="sm">No services to display.</BumbleCDText>}
    {rows.map(row => <BumbleCDPaper key={row.id} withBorder p="md">
      <BumbleCDGroup justify="space-between">
        <BumbleCDStack gap={4}>
          <BumbleCDText fw={600}>{row.slug}</BumbleCDText>
          <BumbleCDText size="xs">{row.project} / {row.environment} · v{row.version}</BumbleCDText>
        </BumbleCDStack>
        <BumbleCDGroup gap="xs">
          <StatusBadge state={row.state} />
          {showRuns && row.run && <BumbleCDButton variant="default" component={Link} to={'/stacks/runs/' + row.run + '/'}>Run #{row.run}</BumbleCDButton>}
          {retry && row.state === 'failed' && <BumbleCDButton variant="default" disabled={busy} onClick={() => retry(row.id)}>Retry</BumbleCDButton>}
          {row.job && <BumbleCDButton variant="default" component={Link} to={'/apps/' + row.service + '/deployments/' + row.job + '/'}>Deployment #{row.job}</BumbleCDButton>}
          <BumbleCDButton variant="default" component={Link} to={'/apps/' + row.service + '/'}>Open service</BumbleCDButton>
        </BumbleCDGroup>
      </BumbleCDGroup>
    </BumbleCDPaper>)}
  </BumbleCDStack>;
}

function ServiceList({ id }: { id: number }) {
  const { data, error, reload } = useResource('stacks/' + id + '/instances/', instances);
  if (error) return <ErrorState title="Could not load services" description={errorDescription(error)} onRetry={reload} />;
  return data ? <Rows rows={data.instances} showRuns /> : <LoadingState label="Loading created services" />;
}

function Results({ bootstrap, id }: Props & { id: number }) {
  const path = 'stack-runs/' + id + '/';
  const { data, error, reload } = useResource(path, run);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data?.state !== 'running' || error) return;
    const timer = window.setTimeout(reload, 3500);
    return () => window.clearTimeout(timer);
  }, [data, error, reload]);
  async function retry(instance: number) {
    setBusy(true);
    setProblem('');
    try {
      await request(path, run, undefined, { body: { retry: instance }, csrf: bootstrap.csrf });
      reload();
    } catch (e) { setProblem(problemText(e)); } finally { setBusy(false); }
  }
  if (error) return <ErrorState title="Run unavailable" description={errorDescription(error)} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading stack run" />;
  return <BumbleCDStack gap="xl">
    <PageHeader title={'Stack run #' + id} eyebrow={'Version ' + data.version + ' / ' + data.state}
      actions={<BumbleCDButton variant="default" component={Link} to={'/stacks/' + data.stack + '/'}>View Stack</BumbleCDButton>} />
    {problem && <BumbleCDAlert color="red">{problem}</BumbleCDAlert>}
    <Rows rows={data.instances} retry={bootstrap.stackPermissions?.includes('use') ? retry : undefined} busy={busy} />
  </BumbleCDStack>;
}

function Overview({ data, bootstrap, reload }: Props & { data: Details; reload: () => void }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'versions';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(data.name + ' copy');
  const [members, setMembers] = useState(data.members ?? []);
  const can = (action: string) => bootstrap.stackPermissions?.includes(action);
  const base = 'stacks/' + data.id + '/';
  const csrf = bootstrap.csrf;
  async function action(task: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    try { await task(); } catch (e) { setProblem(problemText(e)); } finally { setBusy(false); setDeleting(false); }
  }
  const open = (tab: string) => { setProblem(''); setParams({ tab }); };
  if (can('change') && tab === 'edit') return <Editor existing={data} onSaved={reload} name={data.name} definition={data.versions[0]!.definition} people={data.people} bootstrap={bootstrap} />;
  return <BumbleCDStack gap="xl">
    <PageHeader title={data.name} eyebrow={'Stacks / ' + label(data.versions[0]!.definition.kind) + ' / v' + data.version} description={data.description}
      actions={<>
        <BumbleCDButton variant="default" component={Link} to="/stacks/">All stacks</BumbleCDButton>
        {can('use') && <BumbleCDButton component={Link} to={'/' + base + 'create/'}>Create services</BumbleCDButton>}
      </>} />
    <BumbleCDGroup gap="xs">
      <BumbleCDButton variant="default" onClick={() => open('versions')}>Versions</BumbleCDButton>
      <BumbleCDButton variant="default" onClick={() => open('services')}>Created services</BumbleCDButton>
      {can('change') && <BumbleCDButton variant="default" onClick={() => open('edit')}>Edit Stack</BumbleCDButton>}
      {can('create') && <BumbleCDButton variant="default" onClick={() => open('duplicate')}>Duplicate Stack</BumbleCDButton>}
      {can('manage_access') && <BumbleCDButton variant="default" onClick={() => open('access')}>Manage access</BumbleCDButton>}
      {can('delete') && <BumbleCDButton variant="default" c="red" onClick={() => setDeleting(true)}>Delete Stack</BumbleCDButton>}
    </BumbleCDGroup>
    {problem && <BumbleCDAlert color="red">{problem}</BumbleCDAlert>}
    {tab === 'duplicate' && can('create') && <Section title="Duplicate Stack" hint="Creates a new stack from the latest version. Member assignments are excluded.">
      <BumbleCDTextInput label="New stack name" placeholder="Stack name" value={name} maxLength={100} onChange={e => setName(e.currentTarget.value)} />
      <BumbleCDGroup><BumbleCDButton variant="default" loading={busy} onClick={() => action(async () => {
        const copy = await request('stacks/', saved, undefined, { body: { name, duplicate: data.id, description: data.description }, csrf });
        await navigate('/stacks/' + copy.id + '/');
      })}>Save copy</BumbleCDButton></BumbleCDGroup>
    </Section>}
    {tab === 'access' && can('manage_access') && <>
      <Members people={data.people} selected={members} change={setMembers} />
      <BumbleCDGroup><BumbleCDButton loading={busy} variant="default" onClick={() => action(async () => {
        await request(base, saved, undefined, { method: 'PATCH', body: { members }, csrf });
        reload();
        open('versions');
      })}>Save access</BumbleCDButton></BumbleCDGroup>
    </>}
    {tab === 'services' && <Section title="Created services"><ServiceList id={data.id} /></Section>}
    {tab === 'versions' && <Section title="Versions" hint="Restoring a version creates a new revision. Existing services stay unchanged.">
      <BumbleCDPaper withBorder p="sm">
        <BumbleCDAccordion>
          {data.versions.map(v => <BumbleCDAccordion.Item key={v.number} value={String(v.number)}>
            <BumbleCDAccordion.Control>Version {v.number} · {v.author} · {day(v.created)}{v.notes && ' — ' + v.notes}</BumbleCDAccordion.Control>
            <BumbleCDAccordion.Panel>
              <BumbleCDStack gap="sm">
                {v.definition.fields.map(f => <BumbleCDGroup justify="space-between" key={f.key}>
                  <BumbleCDText size="sm">{f.name} · {f.type}{!f.configurable && ' · locked'}</BumbleCDText>
                  <BumbleCDText size="sm" className={classes.wrap}>{f.type === 'secret' ? 'Provided at creation' : f.default || '—'}</BumbleCDText>
                </BumbleCDGroup>)}
                {can('change') && v.number !== data.version && <BumbleCDGroup>
                  <BumbleCDButton variant="default" loading={busy} onClick={() => action(async () => {
                    await request(base + 'versions/', saved, undefined, { body: { revision: data.version, restore: v.number, notes: 'Restored version ' + v.number }, csrf });
                    reload();
                  })}>Restore version {v.number}</BumbleCDButton>
                </BumbleCDGroup>}
              </BumbleCDStack>
            </BumbleCDAccordion.Panel>
          </BumbleCDAccordion.Item>)}
        </BumbleCDAccordion>
      </BumbleCDPaper>
    </Section>}
    <ConfirmDialog opened={deleting} title={'Delete ' + data.name + '?'} description="This deletes every saved version and its run history. Created services and their volumes remain in place."
      confirmLabel="Delete Stack" busy={busy} onClose={() => setDeleting(false)} onConfirm={() => action(async () => {
        await request(base, z.object({ deleted: z.boolean() }), undefined, { method: 'DELETE', body: {}, csrf });
        await navigate('/stacks/');
      })} />
  </BumbleCDStack>;
}

function Detail({ bootstrap, id }: Props & { id: number }) {
  const create = useMatch('/stacks/:stackId/create/');
  const { data, error, reload } = useResource('stacks/' + id + '/', details);
  if (error) return <ErrorState title="Stack unavailable" description={errorDescription(error)} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading stack versions" />;
  return create ? <Wizard key={data.id} bootstrap={bootstrap} data={data} /> : <Overview key={data.id + '-' + data.version} bootstrap={bootstrap} data={data} reload={reload} />;
}

export default function Stacks({ bootstrap }: Props) {
  const { serviceId, stackId, runId } = useParams();
  if (serviceId) return <Capture key={serviceId} bootstrap={bootstrap} id={Number(serviceId)} />;
  if (runId) return <Results key={runId} bootstrap={bootstrap} id={Number(runId)} />;
  if (stackId) return <Detail key={stackId} bootstrap={bootstrap} id={Number(stackId)} />;
  return <Library bootstrap={bootstrap} />;
}
