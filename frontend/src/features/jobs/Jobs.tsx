import { type ReactNode, useState } from 'react';
import { CalendarClock, Plus, RefreshCw } from 'lucide-react';
import { z } from 'zod';

import classes from './Jobs.module.css';
import { useRuntimeRefresh } from '@/features/services/Runtime';
import { errorDescription, request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUnsavedChanges } from '@/lib/hooks';
import {
  ConfirmDialog, ConsoleView, EmptyState, ErrorState, FormActions, FormFieldGrid,
  LoadingState, PageHeader, Section, StatusBadge, BumbleCDAlert, BumbleCDButton,
  BumbleCDCard, BumbleCDGroup, BumbleCDNumberInput, BumbleCDSimpleGrid, BumbleCDStack, BumbleCDText, BumbleCDTextarea,
  BumbleCDTextInput,
} from '@/ui';

const fields = z.object({
  name: z.string().trim().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens.'),
  command: z.string().max(4096).refine(value => value.trim().length > 0, 'Enter a command.'),
  timeout: z.number().int().min(10).max(86400),
  schedule: z.string().trim().max(100).refine(value => !value || value.split(/\s+/).length === 5,
    'Enter five cron fields or leave the schedule blank.'),
});
const definition = fields.extend({ id: z.number(), revision: z.number(), enabled: z.boolean() });
const history = z.object({
  id: z.number(), job_id: z.number().nullable(), name: z.string(), state: z.string(),
  deployment_id: z.number().nullable(), created_at: z.string(), finished_at: z.string().nullable(),
  scheduled_for: z.string().nullable(), actor__username: z.string().nullable(),
  message: z.string(), cancel_requested: z.boolean(), exit_code: z.number().nullable(),
});
const listing = z.object({
  name: z.string(), deployment: z.number().nullable(), blocked: z.string(),
  jobs: definition.array(), runs: history.array(),
});
const detail = z.object({ command: z.string(), output: z.string() });
const result = z.object({ message: z.string() });
type Job = z.infer<typeof definition>;
type Run = z.infer<typeof history>;
type Change = { action: string; id?: number; revision?: number } & Partial<z.infer<typeof fields>>;
type Confirm = { title: string; description: string; label: string; change: Change };

const empty: Job = { id: 0, revision: 0, enabled: true, command: '', name: '', timeout: 600, schedule: '' };

function JobEditor({ initial, saving, onSave, onClose }: {
  initial: Job; saving: boolean; onSave: (change: Change) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof Job, string>>>();
  useUnsavedChanges(draft !== initial && !saving);

  function change<K extends keyof Job>(key: K, value: Job[K]) {
    setDraft({ ...draft, [key]: value });
    if (errors?.[key]) setErrors({ ...errors, [key]: undefined });
  }

  function submit() {
    const parsed = fields.safeParse(draft);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map(issue => [issue.path[0], issue.message])));
      return;
    }
    setErrors(undefined);
    onSave({ action: initial.id ? 'update' : 'create', id: initial.id, revision: initial.revision, ...parsed.data });
  }

  return (
    <Section title={initial.id ? 'Edit job' : 'New job'}>
      <BumbleCDCard>
        <form className={classes.form} noValidate onSubmit={event => { event.preventDefault(); submit(); }}>
          <BumbleCDStack gap="md">
            <FormFieldGrid>
              <BumbleCDTextInput required label="Job name" placeholder="daily-report"
                description="Unique within this service." value={draft.name} error={errors?.name}
                onChange={event => change('name', event.currentTarget.value)} />
              <BumbleCDTextInput label="Schedule (UTC)" placeholder="0 6 * * *"
                description="Use five cron fields or leave blank for manual runs."
                value={draft.schedule} error={errors?.schedule}
                onChange={event => change('schedule', event.currentTarget.value)} />
              <BumbleCDNumberInput required label="Timeout (seconds)" placeholder="600"
                description="From 10 seconds to 24 hours." hideControls allowDecimal={false}
                value={draft.timeout || ''} error={errors?.timeout}
                onChange={value => change('timeout', Number(value))} />
            </FormFieldGrid>
            <BumbleCDTextarea required label="Command" description="Runs with /bin/sh in the deployed image. Reference secrets through environment variables."
              placeholder="python manage.py send_reports" autosize minRows={3} maxRows={8}
              value={draft.command} error={errors?.command} onChange={event => change('command', event.currentTarget.value)} />
            <FormActions hint={draft.schedule.trim() && initial.enabled ? 'The schedule starts on the next matching UTC minute.' : undefined}>
              <BumbleCDButton type="button" variant="default" onClick={onClose} disabled={saving}>Cancel</BumbleCDButton>
              <BumbleCDButton type="submit" loading={saving}>Save job</BumbleCDButton>
            </FormActions>
          </BumbleCDStack>
        </form>
      </BumbleCDCard>
    </Section>
  );
}

function RunOutput({ path, run }: { path: string; run: Run }) {
  const { data, loading, error, reload } = useResource(path + run.id + '/', detail);
  if (error) return <ErrorState description={errorDescription(error)} onRetry={reload} />;
  if (loading || !data) return <LoadingState />;
  return <ConsoleView title={'Run #' + run.id} label="Job output" size="compact"
    meta="Last 200 lines, up to 32K characters" content={'$ ' + data.command + '\n' + data.output} />;
}

function JobRow({ title, detail, meta, trailing }: {
  title: string; detail: string; meta: ReactNode; trailing: ReactNode;
}) {
  return (
    <BumbleCDGroup justify="space-between" gap="md" wrap="wrap">
      <BumbleCDStack gap="xs" miw={0}>
        <BumbleCDGroup gap="xs">
          <BumbleCDText fw={600} size="sm" className={classes.wrap}>{title}</BumbleCDText>
          {meta}
        </BumbleCDGroup>
        <BumbleCDText size="xs" className={classes.wrap}>{detail}</BumbleCDText>
      </BumbleCDStack>
      {trailing}
    </BumbleCDGroup>
  );
}

function RunRow({ path, run, busy, confirm }: {
  path: string; run: Run; busy: boolean; confirm: (value: Confirm) => void;
}) {
  const [open, setOpen] = useState(false);
  const origin = run.scheduled_for ? 'Scheduled' : 'Manual';
  const status = run.cancel_requested && !run.finished_at ? 'cancelling' : run.state;
  const time = new Date(run.created_at).toLocaleString();
  const summary = [time, origin, run.actor__username, run.deployment_id && 'Deployment #' + run.deployment_id,
    run.exit_code !== null && 'Exit ' + run.exit_code].filter(Boolean).join(' · ');
  return (
    <BumbleCDCard>
      <BumbleCDStack gap="sm">
        <JobRow title={run.name + ' #' + run.id} detail={summary}
          meta={<StatusBadge state={status} tone={status === 'timed_out' ? 'danger' : undefined} />}
          trailing={run.finished_at ? (
            <BumbleCDButton variant="default" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide output' : 'View output'}
            </BumbleCDButton>
          ) : (
            <BumbleCDButton variant="default" disabled={busy || run.cancel_requested || run.state === 'cleaning'}
              onClick={() => confirm({ title: 'Cancel run #' + run.id + '?', label: 'Cancel run',
                description: 'This stops the job. Any changes already made by the command will remain.',
                change: { action: 'cancel', id: run.id } })}>Cancel run</BumbleCDButton>
          )} />
        {run.message && <BumbleCDText size="sm">{run.message}</BumbleCDText>}
        {open && <RunOutput path={path} run={run} />}
      </BumbleCDStack>
    </BumbleCDCard>
  );
}

function JobList({ data, busy, edit, send, confirm }: {
  data: z.infer<typeof listing>; busy: boolean; edit: (job: Job) => void;
  send: (change: Change) => void; confirm: (value: Confirm) => void;
}) {
  const running = new Set(data.runs.filter(run => !run.finished_at).map(run => run.job_id));
  if (!data.jobs.length) {
    return <EmptyState title="No jobs yet" icon={<CalendarClock size={20} />}
      description="Add a command to run on demand or on a schedule." />;
  }
  return (
    <Section title="Saved jobs">
      <BumbleCDStack gap="sm">
        {data.jobs.map(job => {
          const target = { id: job.id, revision: job.revision };
          const state = job.schedule ? job.enabled ? 'scheduled' : 'paused' : 'manual';
          return (
            <BumbleCDCard key={job.id}>
              <JobRow title={job.name} meta={<StatusBadge state={state} />}
                detail={(job.schedule ? job.schedule + ' UTC · ' : '') + job.timeout + 's timeout'}
                trailing={<BumbleCDSimpleGrid cols={{ base: 2, xs: job.schedule ? 4 : 3 }} spacing="xs" verticalSpacing="xs">
                  <BumbleCDButton variant="default" disabled={busy || !!data.blocked || running.has(job.id)}
                    onClick={() => send({ action: 'run', ...target })}>Run now</BumbleCDButton>
                  {job.schedule && <BumbleCDButton variant="default" disabled={busy}
                    onClick={() => send({ action: job.enabled ? 'pause' : 'resume', ...target })}>
                    {job.enabled ? 'Pause' : 'Resume'}
                  </BumbleCDButton>}
                  <BumbleCDButton variant="default" disabled={busy} onClick={() => edit(job)}>Edit</BumbleCDButton>
                  <BumbleCDButton variant="default" disabled={busy || running.has(job.id)}
                    onClick={() => confirm({ title: 'Delete ' + job.name + '?', label: 'Delete job',
                      description: 'This removes the command and its schedule. Previous runs stay in the history.',
                      change: { action: 'delete', ...target } })}>Delete</BumbleCDButton>
                </BumbleCDSimpleGrid>} />
            </BumbleCDCard>
          );
        })}
      </BumbleCDStack>
    </Section>
  );
}

export default function Jobs({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/jobs/';
  const { data, loading, error, refreshing, reload } = useResource(path, listing);
  const [editing, setEditing] = useState<Job>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [confirmation, setConfirmation] = useState<Confirm>();
  useRuntimeRefresh(!!data && !refreshing && !busy, reload);
  function edit(job?: Job) {
    setEditing(job);
    setFailure('');
    setMessage('');
  }
  async function send(change: Change) {
    setBusy(true);
    setFailure('');
    setMessage('');
    try {
      const saved = await request(path, result, undefined, { body: change, csrf: bootstrap.csrf });
      setMessage(saved.message);
      setEditing(undefined);
      reload();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Could not complete this action.');
    } finally {
      setConfirmation(undefined);
      setBusy(false);
    }
  }
  if (error) return <ErrorState description={errorDescription(error)} onRetry={reload} />;
  if (loading || !data) return <LoadingState />;
  return (
    <BumbleCDStack gap="xl">
      <PageHeader title="Jobs" eyebrow={data.name}
        description="Run commands in a separate container with the deployed environment and limits. Jobs have no mounted volumes or public routes."
        actions={<BumbleCDGroup gap="sm">
          <BumbleCDButton variant="default" leftSection={<RefreshCw size={15} />} loading={refreshing} onClick={reload}>Refresh</BumbleCDButton>
          {!editing && <BumbleCDButton leftSection={<Plus size={16} />} onClick={() => edit(empty)}>New job</BumbleCDButton>}
        </BumbleCDGroup>} />
      {data.blocked && <BumbleCDAlert color="yellow">{data.blocked}</BumbleCDAlert>}
      {message && <BumbleCDAlert color="green">{message}</BumbleCDAlert>}
      {failure && <BumbleCDAlert color="red">{failure}</BumbleCDAlert>}
      {editing ? <JobEditor initial={editing} saving={busy} onSave={send} onClose={() => edit()} /> :
        <JobList data={data} send={send} busy={busy} edit={edit} confirm={setConfirmation} />}
      {!!data.runs.length && <Section title="Run history" hint="Active runs and the last 50 results from the past 14 days.">
        <BumbleCDStack gap="sm">
          {data.runs.map(run => <RunRow key={run.id} path={path} run={run} busy={busy || !!editing} confirm={setConfirmation} />)}
        </BumbleCDStack>
      </Section>}
      {confirmation && <ConfirmDialog opened title={confirmation.title} description={confirmation.description}
        confirmLabel={confirmation.label} onClose={() => setConfirmation(undefined)}
        onConfirm={() => send(confirmation.change)} busy={busy} />}
    </BumbleCDStack>
  );
}
