import { useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { z } from 'zod';

import { Events, eventsSchema, useRuntimeRefresh } from '@/features/services/Runtime';
import { errorDescription, request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUnsavedChanges } from '@/lib/hooks';
import {
  ErrorState, FormFieldGrid, LoadingState, PageHeader, Section, StatusBand, BumbleCDActionIcon, BumbleCDAlert, BumbleCDButton,
  BumbleCDCard, BumbleCDGroup, BumbleCDNativeSelect, BumbleCDNumberInput, BumbleCDStack, BumbleCDText,
} from '@/ui';
import { format, point } from './Monitoring';

const count = z.number().int().min(1).max(100);
const automatic = z.object({
  automatic: z.literal(true), revision: z.number(), minimum: count, maximum: count,
  cpu: count.nullable(), memory: count.nullable(), interval: z.number().int().min(30).max(600),
  stabilization: z.number().int().min(60).max(1800), step: z.number().int().min(1).max(10),
});
const scaling = z.object({
  name: z.string(), can_manage: z.boolean(), blocked: z.string(), status: z.string(),
  revision: z.number(), replicas: count, memory_limit: z.number().nullable(), cpu_limit: z.number().nullable(),
  policy: z.union([automatic.omit({ revision: true }), z.strictObject({})]),
  current: point.nullable(), events: eventsSchema,
});

const manual = z.object({ automatic: z.literal(false), revision: z.number(), replicas: count });
const validate = z.discriminatedUnion('automatic', [manual, automatic])
  .refine(v => !v.automatic || v.minimum <= v.maximum, 'Minimum replicas cannot exceed maximum replicas.')
  .refine(v => !v.automatic || v.cpu || v.memory, 'Enter at least one CPU or memory target.');

function initial(data: z.infer<typeof scaling>) {
  return {
    revision: data.revision, replicas: data.replicas, automatic: false, minimum: 1,
    maximum: Math.max(5, data.replicas), interval: 30, stabilization: 300, step: 2,
    cpu: data.cpu_limit ? 70 : null, memory: data.memory_limit ? 80 : null, ...data.policy,
  };
}

type Draft = ReturnType<typeof initial>;
type Setting = Exclude<keyof Draft, 'revision' | 'automatic'>;

function ReplicaInput({ label, description, value, max, disabled, onChange }: {
  label: string; description: string; value: number; max: number; disabled: boolean;
  onChange: (value: number | string) => void;
}) {
  const handlers = useRef<BumbleCDNumberInput.Handlers>(undefined);
  return (
    <BumbleCDNumberInput label={label} description={description} placeholder="1" required
      handlersRef={handlers} min={1} max={max} hideControls allowDecimal={false} disabled={disabled}
      value={value ?? ''} onChange={onChange}
      leftSectionPointerEvents="all" rightSectionPointerEvents="all"
      leftSection={
        <BumbleCDActionIcon type="button" aria-label={'Decrease ' + label} variant="default" size="sm"
          disabled={disabled || value <= 1} onClick={() => handlers.current?.decrement()}>
          <Minus size={14} />
        </BumbleCDActionIcon>
      }
      rightSection={
        <BumbleCDActionIcon type="button" aria-label={'Increase ' + label} variant="default" size="sm"
          disabled={disabled || value >= max} onClick={() => handlers.current?.increment()}>
          <Plus size={14} />
        </BumbleCDActionIcon>
      } />
  );
}

function Editor({ data, path, csrf, reload }: {
  data: z.infer<typeof scaling>; path: string; csrf: string; reload: () => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const values = draft ?? initial(data);
  const changed = draft && draft.revision !== data.revision;
  useUnsavedChanges(!!draft);
  function edit(change: Partial<Draft>) {
    setDraft({ ...values, ...change });
    setMessage('');
    setError('');
  }
  async function save() {
    const result = validate.safeParse(values);
    if (!result.success) {
      const issue = result.error.issues[0];
      setError(issue?.path.length ? 'Check ' + String(issue.path[0]) + '. ' + issue.message : issue?.message ?? 'Check your settings.');
      return;
    }
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const saved = await request(path, z.object({ message: z.string() }), undefined, { body: result.data, csrf });
      setMessage(saved.message);
      setDraft(undefined);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scaling settings could not be saved.');
    } finally { setSaving(false); }
  }
  function number(key: Setting, label: string, description: string, min = 1, max = 100) {
    if (key === 'minimum' || key === 'maximum' || key === 'step' || key === 'replicas') {
      return <ReplicaInput label={label} description={description} disabled={saving} max={max}
        value={values[key]} onChange={value => edit({ [key]: typeof value === 'number' ? value : null })} />;
    }
    const optional = key === 'cpu' || key === 'memory';
    const unavailable = key === 'cpu' && !data.cpu_limit || key === 'memory' && !data.memory_limit;
    return (
      <BumbleCDNumberInput label={label} description={unavailable ? 'Deploy a limit to enable this target.' : description}
        placeholder={optional ? 'Off' : String(min)} min={min} max={max} value={values[key] ?? ''}
        allowDecimal={false} hideControls required={!optional} disabled={unavailable || saving}
        onChange={value => edit({ [key]: typeof value === 'number' ? value : null })} />
    );
  }
  return (
    <Section title="Scaling policy" hint="Only the running service changes. The saved deployment configuration stays intact.">
      <BumbleCDCard>
        {data.blocked ? <BumbleCDText size="sm">{data.blocked}</BumbleCDText> :
          !data.can_manage ? <BumbleCDText size="sm">Ask an owner for permission to manage scaling.</BumbleCDText> :
            <form noValidate onSubmit={e => { e.preventDefault(); void save(); }}>
              <BumbleCDStack gap="lg">
                <FormFieldGrid>
                  <BumbleCDNativeSelect label="Mode" description="Choose who sets the replica count." required
                    value={values.automatic ? 'automatic' : 'manual'} disabled={saving}
                    data={[{ value: 'manual', label: 'Manual' }, { value: 'automatic', label: 'Automatic' }]}
                    onChange={e => edit({ automatic: e.currentTarget.value === 'automatic' })} />
                  {values.automatic ? <>
                    {number('minimum', 'Minimum replicas', 'Smallest number to keep running.')}
                    {number('maximum', 'Maximum replicas', 'Upper bound, subject to quotas.')}
                  </> : number('replicas', 'Replicas', 'Keep this count until the next deployment.')}
                </FormFieldGrid>
                {values.automatic && <>
                  <Section title="Resource targets" hint="Set at least one target. BumbleCD follows whichever resource needs more replicas.">
                    <FormFieldGrid>
                      {number('cpu', 'CPU target (%)', 'Average share of the per-replica CPU limit.')}
                      {number('memory', 'Memory target (%)', 'Average share of the per-replica memory limit.')}
                    </FormFieldGrid>
                  </Section>
                  <Section title="Scaling speed" hint="BumbleCD waits for a complete set of fresh readings before acting.">
                    <FormFieldGrid>
                      {number('interval', 'Change interval (seconds)', 'Wait 30–600 seconds between changes.', 30, 600)}
                      {number('step', 'Maximum increase', 'Add up to 10 replicas per change.', 1, 10)}
                      {number('stabilization', 'Scale-down window (seconds)', 'Wait 60–1,800 seconds before removing one.', 60, 1800)}
                    </FormFieldGrid>
                  </Section>
                </>}
                {changed && <BumbleCDAlert color="yellow">The service changed while you were editing. Discard changes to load the latest settings.</BumbleCDAlert>}
                {error && <BumbleCDAlert color="red" role="alert">{error}</BumbleCDAlert>}
                {message && <BumbleCDText size="sm" role="status">{message}</BumbleCDText>}
                <BumbleCDGroup>
                  {draft && <BumbleCDButton type="button" variant="default" disabled={saving}
                    onClick={() => { setDraft(undefined); setError(''); reload(); }}>Discard changes</BumbleCDButton>}
                  <BumbleCDButton type="submit" loading={saving}>Save scaling policy</BumbleCDButton>
                </BumbleCDGroup>
              </BumbleCDStack>
            </form>}
      </BumbleCDCard>
    </Section>
  );
}

export default function Scaling({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/scaling/';
  const { data, error, loading, refreshing, reload } = useResource(path, scaling);
  useRuntimeRefresh(!!data && !refreshing, reload);
  return (
    <BumbleCDStack gap="xl">
      <PageHeader title="Scaling" eyebrow={data?.name ?? 'Service'}
        description="Manage replicas for this service."
        actions={<BumbleCDButton component={Link} to={'/apps/' + bootstrap.id + '/monitoring/'} variant="default">View monitoring</BumbleCDButton>} />
      {error && <ErrorState description={errorDescription(error)} onRetry={reload} />}
      {loading && <LoadingState />}
      {data && <>
        <StatusBand items={[
          { label: 'Current mode', value: 'automatic' in data.policy ? 'Automatic' : 'Manual' },
          { label: 'Replicas', value: (data.current?.running ?? '—') + ' / ' + data.replicas, hint: 'Running / target' },
          { label: 'CPU limit', value: format(data.cpu_limit, ' m'), hint: 'Per replica' },
          { label: 'Memory limit', value: format(data.memory_limit, ' MiB'), hint: 'Per replica' },
        ]} />
        {data.status && !data.blocked && <BumbleCDText size="sm">{data.status}</BumbleCDText>}
        <Editor key={path} data={data} path={path} csrf={bootstrap.csrf} reload={reload} />
        <Events title="Scaling history" events={data.events} />
      </>}
    </BumbleCDStack>
  );
}
