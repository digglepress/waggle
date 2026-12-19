import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { z } from 'zod';

import { ProbeEditor, probesSchema, type Probes } from './ProbeEditor';
import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ConsoleView, EmptyState, ErrorState, FormActions, FormFieldGrid, FormSection, LoadingState,
  PageHeader, PaginationControls, PartialNotice, StatusBadge, StickyActionBar, BumbleCDAlert,
  BumbleCDButton, BumbleCDStack, BumbleCDTextInput,
} from '@/ui';

const healthSettings = z.object({
  probes: probesSchema.optional(),
  healthcheck: z.string().max(500),
  health_interval: z.coerce.number().int().min(1),
  health_timeout: z.coerce.number().int().min(1),
  health_start_period: z.coerce.number().int().min(0),
  health_retries: z.coerce.number().int().min(1),
});
const health = z.object({ name: z.string(), settings: healthSettings });
const inspection = z.object({
  name: z.string(),
  output: z.string().optional(),
  page: z.number().optional(),
  pages: z.number().optional(),
  items: z.array(deploymentSchema.extend({ image: z.string(), operation: z.string() })).optional(),
  tasks: z.array(z.object({ id: z.string(), node: z.string(), state: z.string(), message: z.string() })).optional(),
});
const message = z.object({ message: z.string() });
const fields = [
  ['health_interval', 'Interval (s)', 1, 'Time between Docker checks.'],
  ['health_timeout', 'Timeout (s)', 1, 'Time allowed for each check.'],
  ['health_start_period', 'Start period (s)', 0, 'Startup grace period for failures.'],
  ['health_retries', 'Retries', 1, 'Failures before Docker replaces a task.'],
] as const;

export function HealthChecks({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/health/';
  const { data, error, reload } = useResource(path, health);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [probes, setProbes] = useState<Probes>();
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  useEffect(() => { if (status) setDirty(false); }, [status]);

  async function save(form: HTMLFormElement) {
    if (busy) return;
    setStatus('');
    const parsed = healthSettings.safeParse({ ...Object.fromEntries(new FormData(form)), probes: probes ?? data?.settings.probes });
    if (!parsed.success) {
      setProblem('Enter a valid command and positive health check timings.');
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      const reply = await request(path, message, undefined, { body: parsed.data, csrf: bootstrap.csrf });
      setStatus(reply.message);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not save health checks.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Service / Runtime"
        title="Health checks"
        subtitle={data?.name}
        actions={<BumbleCDButton component={Link} to={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</BumbleCDButton>}
      />
      {(problem || (error && data)) && <BumbleCDAlert color="red">{problem || error?.message}</BumbleCDAlert>}
      {status && <BumbleCDAlert color="green">{status}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading health checks" rows={1} />}
      {error && !data && (
        <ErrorState title="Health checks could not load" description={error.message} onRetry={reload} />
      )}
      {data && (
        <FormSection title="Container probe" description="Configure Swarm health check command and timing thresholds.">
          <form
            className="wg-form wg-form-wide"
            onChange={() => setDirty(true)}
            onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}
          >
            <BumbleCDStack gap="lg">
              <BumbleCDTextInput
                name="healthcheck"
                label="Health check command"
                maxLength={500}
                defaultValue={data.settings.healthcheck}
                description="Leave blank to use the image default."
              />
              <FormFieldGrid>
                {fields.map(([name, label, minimum, description]) => (
                  <BumbleCDTextInput
                    key={name}
                    name={name}
                    label={label}
                    description={description}
                    type="number"
                    min={minimum}
                    required
                    defaultValue={data.settings[name]}
                  />
                ))}
              </FormFieldGrid>
              <ProbeEditor value={probes ?? data.settings.probes ?? {}} onChange={value => { setDirty(true); setProbes(value); }} />
              {dirty ? (
                <StickyActionBar dirty={dirty} hint="Unsaved health check changes">
                  <BumbleCDButton type="submit" loading={busy} disabled={busy}>Save health check</BumbleCDButton>
                </StickyActionBar>
              ) : (
                <FormActions>
                  <BumbleCDButton type="submit" loading={busy} disabled={busy}>Save health check</BumbleCDButton>
                </FormActions>
              )}
            </BumbleCDStack>
          </form>
        </FormSection>
      )}
    </BumbleCDStack>
  );
}

export function Inspection({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/' + bootstrap.id + '/';
  const section = bootstrap.screen;
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page')) || 1;
  const setPage = (next: number) => setParams({ page: String(next) });
  const [revision, setRevision] = useState(0);
  const { data, error, refreshing } = useResource(
    'services/' + bootstrap.id + '/' + section + '/?page=' + page + '&refresh=' + revision,
    inspection,
  );
  const [rollbackJob, setRollbackJob] = useState<{ id: number; image: string }>();
  const rollbackForm = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (section !== 'logs') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRevision((previous) => previous + 1);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [section]);

  const title = section === 'history' ? 'Deployment history' : section === 'logs' ? 'Runtime logs' : 'Containers';

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Service / Inspection"
        title={title}
        subtitle={data?.name}
        actions={<BumbleCDButton component={Link} to={base} variant="default">Service overview</BumbleCDButton>}
        meta={refreshing ? <span className="wg-page-meta-item">Refreshing…</span> : undefined}
      />

      {error && data && <PartialNotice onRetry={() => setRevision((previous) => previous + 1)}>{error.message}</PartialNotice>}
      {!data && !error && <LoadingState label="Loading service activity" rows={3} />}
      {error && !data && (
        <ErrorState
          title="This view could not load"
          description={error.message}
          onRetry={() => setRevision((previous) => previous + 1)}
        />
      )}

      {data?.output !== undefined && (
        <ConsoleView
          title="Service logs"
          meta="bounded tail · auto-refresh 15s"
          content={data.output}
          emptyText="No runtime logs available."
          label="Runtime logs"
          size="tall"
          wrap={false}
          filterable
          actions={
            <button
              type="button"
              className="wg-console-btn"
              onClick={() => setRevision((previous) => previous + 1)}
              disabled={refreshing}
            >
              <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          }
        />
      )}

      {data?.tasks && data.tasks.length === 0 && (
        <EmptyState
          title="No containers reported"
          description="The service does not currently report any running tasks."
        />
      )}
      {data?.tasks && data.tasks.length > 0 && (
        <div className="wg-table-wrap">
          <table className="wg-table">
            <thead>
              <tr>
                <th scope="col">Task ID</th>
                <th scope="col">Node</th>
                <th scope="col">State</th>
                <th scope="col">Message</th>
              </tr>
            </thead>
            <tbody>
              {data.tasks.map((task) => (
                <tr key={task.id}>
                  <td><code>{task.id.slice(0, 16)}</code></td>
                  <td className="wg-mono">{task.node}</td>
                  <td><StatusBadge state={task.state} /></td>
                  <td>{task.message || <span className="wg-help">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data?.items && data.items.length === 0 && (
        <EmptyState
          title="No deployments yet"
          description="Deploy this service to start a history of images and rolling updates."
        />
      )}
      {data?.items && data.items.length > 0 && (
        <div className="wg-table-wrap">
          <table className="wg-table">
            <thead>
              <tr>
                <th scope="col">Deployment</th>
                <th scope="col">Image</th>
                <th scope="col">State</th>
                <th scope="col" className="wg-numeric"><span className="wg-visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((job) => (
                <tr key={job.id}>
                  <td>
                    <Link to={base + 'deployments/' + job.id + '/'}>
                      {job.operation} #{job.id}
                    </Link>
                  </td>
                  <td><code>{job.image || '—'}</code></td>
                  <td><StatusBadge state={job.state} label={job.state_label} /></td>
                  <td className="wg-numeric">
                    {job.state === 'submitted' && job.image && (
                      <BumbleCDButton
                        variant="default"
                        size="xs"
                        onClick={() => setRollbackJob({ id: job.id, image: job.image })}
                      >
                        Roll back to this
                      </BumbleCDButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!!data?.pages && data.pages > 1 && (
        <PaginationControls page={data.page ?? page} pages={data.pages} onPage={setPage} />
      )}

      <form
        ref={rollbackForm}
        method="post"
        action={rollbackJob ? base + 'history/' + rollbackJob.id + '/rollback/' : ''}
        hidden
      >
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
      </form>
      <ConfirmDialog
        opened={!!rollbackJob}
        onClose={() => setRollbackJob(undefined)}
        onConfirm={() => rollbackForm.current?.submit()}
        title={`Roll back to deployment #${rollbackJob?.id ?? ''}?`}
        tone="brand"
        confirmLabel="Roll back"
        description={rollbackJob && (
          <span>
            Queue a rollback of <strong>{data?.name ?? 'this service'}</strong> to image{' '}
            <code>{rollbackJob.image}</code> from deployment #{rollbackJob.id}. Active replicas will be replaced in a rolling update.
          </span>
        )}
      />
    </BumbleCDStack>
  );
}
