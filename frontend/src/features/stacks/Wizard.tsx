import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { errorDescription, request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, LoadingState, PageHeader, PhaseStepper, BumbleCDAlert, BumbleCDButton, BumbleCDCheckbox,
  BumbleCDGroup, BumbleCDNativeSelect, BumbleCDPaper, BumbleCDSimpleGrid, BumbleCDStack, BumbleCDText, BumbleCDTitle,
} from '@/ui';
import { columns, library, options, plan, problemText, rowSchema, run, type Details, type Plan, type Row } from './contracts';
import { InstanceFields } from './InstanceFields';
import classes from './Stacks.module.css';

function Review({ result }: { result: Plan }) {
  return <BumbleCDStack gap="lg">
    {result.preview.map((item, i) => <BumbleCDPaper withBorder p="lg" key={i}>
      <BumbleCDStack gap="md" className={classes.wrap}>
        <BumbleCDTitle order={2} size="lg">{item.project} / {item.environment} / {item.slug}</BumbleCDTitle>
        {item.warnings.map(w => <BumbleCDAlert color="yellow" key={w}>{w}</BumbleCDAlert>)}
        {item.image && <BumbleCDText size="sm">Image · {item.image}</BumbleCDText>}
        {item.revision && <BumbleCDText size="sm">Commit · {item.revision}</BumbleCDText>}
        {item.node && <BumbleCDText size="sm">Storage node · {item.node}</BumbleCDText>}
        {item.dependency && <BumbleCDText size="sm">Database #{item.dependency} · {item.database} · {item.username}</BumbleCDText>}
        {item.connections.map(c => <BumbleCDText size="sm" key={c.id}>{c.name} · {c.host}</BumbleCDText>)}
        {item.domains.map(d => <BumbleCDText size="sm" key={d.hostname}>{d.hostname}{d.path_prefix} → {d.target_port || 'Service port'}</BumbleCDText>)}
        {item.mounts.map(m => <BumbleCDText size="sm" key={m.target}>{m.source || m.name || 'Temporary memory'} → {m.target}</BumbleCDText>)}
        <BumbleCDSimpleGrid cols={columns}>{item.parameters.map(p => <div key={p.key}>
          <BumbleCDText size="xs" fw={600} c={p.overridden ? 'blue' : 'dimmed'}>{p.name} · {p.overridden ? 'Override' : 'Inherited'}</BumbleCDText>
          <BumbleCDText size="sm">{['connection', 'build_registry', 'submodule_connections'].includes(p.key)
            ? p.value.split(',').map(id => item.connections.find(c => String(c.id) === id)?.name ?? id).join(', ') || '—'
            : p.value || '—'}</BumbleCDText>
        </div>)}</BumbleCDSimpleGrid>
      </BumbleCDStack>
    </BumbleCDPaper>)}
    <BumbleCDText size="sm">{result.deploy ? 'Create and deploy' : 'Create only'} · Approval expires at {new Date(result.expires).toLocaleTimeString()}.</BumbleCDText>
  </BumbleCDStack>;
}

export function Wizard({ data, bootstrap }: { data: Details; bootstrap: Bootstrap }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const base = 'stacks/' + data.id + '/';
  const choices = useResource(base + 'options/', options);
  const stacks = useResource('stacks/', library);
  const [version, setVersion] = useState(data.version);
  const [rows, setRows] = useState<Row[]>([]);
  const nextId = useRef(1);
  const [deploy, setDeploy] = useState(true);
  const [result, setResult] = useState<Plan>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const definition = data.versions.find(v => v.number === version)!.definition;
  const step = confirm ? 3 : result ? 2 : rows.length ? 1 : 0;
  useEffect(() => { window.scrollTo(0, 0); }, [step]);
  if (choices.error || stacks.error) return <ErrorState title="Unable to load targets" description={errorDescription(choices.error ?? stacks.error)}
    onRetry={() => { choices.reload(); stacks.reload(); }} />;
  if (!choices.data || !stacks.data) return <LoadingState label="Loading options" />;
  const targets = choices.data;
  const destination = targets.environments.find(e => e.id === Number(params.get('environment')));

  function add(copy?: Row) {
    setProblem('');
    const values = { ...copy?.values };
    for (const f of definition.fields) if (f.type === 'secret') delete values[f.key];
    const row = {
      id: nextId.current++, slug: '', project: copy?.project ?? destination?.project_id ?? 0,
      environment: copy?.environment ?? destination?.id ?? 0, values,
      domains: (copy?.domains ?? definition.routes).map(d => ({ ...d, hostname: '' })),
      confirm_binds: false, node: copy?.node ?? '', dependency: copy?.dependency ?? null,
      database: copy?.database ?? '', username: copy?.username ?? '', password: '',
    };
    setRows([...rows, row]);
  }
  async function preview() {
    setProblem('');
    setBusy(true);
    try {
      const instances = rows.map((row, i) => {
        const parsed = rowSchema.safeParse(row);
        if (!parsed.success) {
          const field = parsed.error.issues[0]?.path[0];
          const help = field === 'slug' ? 'Enter a lowercase service name using letters, digits and single hyphens.'
            : field === 'domains' ? 'Add a unique hostname or remove the empty domain.' : 'Select a project and environment.';
          throw new Error('Service ' + (i + 1) + ' · ' + help);
        }
        const missing = definition.fields.find(f => f.required && !(row.values[f.key] ?? f.default));
        if (missing) throw new Error(row.slug + ' · Enter ' + missing.name + ' under ' + missing.section + '.');
        return parsed.data;
      });
      const body = { instances, version, deploy: deploy && targets.canDeploy };
      setResult(await request(base + 'plan/', plan, undefined, { csrf: bootstrap.csrf, body }));
    } catch (e) { setProblem(problemText(e)); } finally { setBusy(false); }
  }
  async function apply() {
    if (!result) return;
    setBusy(true);
    setProblem('');
    try {
      const created = await request(base + 'apply/', run, undefined, { csrf: bootstrap.csrf, body: { run: result.run } });
      await navigate('/stacks/runs/' + created.run + '/');
    } catch (e) { setProblem(problemText(e)); } finally { setBusy(false); }
  }
  function back() {
    setProblem('');
    if (confirm) setConfirm(false);
    else if (result) setResult(undefined);
    else setRows([]);
  }
  return <BumbleCDStack gap="xl" className={classes.wizard}>
    <PageHeader title="Create services" eyebrow={'Stacks / ' + data.name + ' / v' + version} />
    <PhaseStepper steps={['Select', 'Configure', 'Plan', 'Apply'].map((label, i) => ({
      label, key: label, state: i === step ? 'active' : i < step ? 'done' : 'pending',
    }))} />
    {step === 0 && <BumbleCDPaper withBorder p="lg">
      <BumbleCDSimpleGrid cols={columns}>
        <BumbleCDNativeSelect label="Stack" description="Choose a saved configuration." value={String(data.id)}
          onChange={e => navigate('/stacks/' + e.currentTarget.value + '/create/?' + params)}
          data={stacks.data.stacks.map(s => ({ label: s.name, value: String(s.id) }))} />
        <BumbleCDNativeSelect label="Version" description="Use a fixed revision for this batch." value={String(version)}
          onChange={e => setVersion(Number(e.currentTarget.value))}
          data={data.versions.map(v => ({ label: 'v' + v.number + (v.notes ? ' · ' + v.notes : ''), value: String(v.number) }))} />
      </BumbleCDSimpleGrid>
    </BumbleCDPaper>}
    {step === 1 && <BumbleCDStack gap="xl" inert={busy}>
      {rows.map((row, index) => <InstanceFields key={row.id} {...{ row, index, definition }} options={targets}
        update={patch => { setProblem(''); setRows(rows.map(r => r.id === row.id ? { ...r, ...patch } : r)); }}
        duplicate={rows.length < 25 ? () => add(row) : undefined}
        remove={rows.length > 1 ? () => { setProblem(''); setRows(rows.filter(r => r.id !== row.id)); } : undefined} />)}
      <BumbleCDGroup justify="space-between">
        <BumbleCDButton variant="default" disabled={busy || rows.length >= 25} onClick={() => add()}>Add service</BumbleCDButton>
        <BumbleCDCheckbox label="Deploy after creation" disabled={!targets.canDeploy} checked={deploy && targets.canDeploy}
          description="Leave unchecked to create only." onChange={e => setDeploy(e.currentTarget.checked)} />
      </BumbleCDGroup>
    </BumbleCDStack>}
    {result && !confirm && <Review result={result} />}
    {result && confirm && <BumbleCDPaper withBorder p="lg">
      <BumbleCDStack gap="md">
        <BumbleCDTitle order={2} size="lg">{result.deploy ? 'Create and deploy' : 'Create only'} · {result.preview.length}</BumbleCDTitle>
        {result.preview.map((p, i) => <BumbleCDText size="sm" key={i}>{p.project} / {p.environment} / {p.slug}</BumbleCDText>)}
        <BumbleCDText size="sm">Each service will be independent. Changes to this stack will leave these services untouched.</BumbleCDText>
      </BumbleCDStack>
    </BumbleCDPaper>}
    {problem && <BumbleCDAlert color="red" title="Check the plan">{problem}</BumbleCDAlert>}
    <BumbleCDGroup justify="flex-end">
      {step > 0 && <BumbleCDButton variant="default" disabled={busy} onClick={back}>{step === 1 ? 'Reset and select again' : 'Back'}</BumbleCDButton>}
      {step === 0 && <BumbleCDButton onClick={() => add()}>Configure services</BumbleCDButton>}
      {step === 1 && <BumbleCDButton loading={busy} onClick={preview}>Generate plan</BumbleCDButton>}
      {step === 2 && <BumbleCDButton onClick={() => setConfirm(true)}>Continue to apply</BumbleCDButton>}
      {step === 3 && <BumbleCDButton loading={busy} onClick={apply}>Apply plan</BumbleCDButton>}
    </BumbleCDGroup>
  </BumbleCDStack>;
}
