import { useEffect, useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  EmptyState, ErrorState, FormActions, LoadingState, PageHeader, ResourceRow, StatusBadge,
  WaggleAlert, WaggleButton, WaggleCard, WaggleGroup, WaggleScrollArea, WaggleStack, WaggleText,
  WaggleTextInput,
} from '@/ui';

const healthSettings = z.object({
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
  page: z.number().optional(), pages: z.number().optional(),
  items: z.array(deploymentSchema.extend({ image: z.string(), operation: z.string() })).optional(),
  tasks: z.array(z.object({ id: z.string(), node: z.string(), state: z.string(), message: z.string() })).optional(),
});
const message = z.object({ message: z.string() });
const fields = [
  ['health_interval', 'Interval', 1], ['health_timeout', 'Timeout', 1],
  ['health_start_period', 'Start period', 0], ['health_retries', 'Retries', 1],
] as const;

export function HealthChecks({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/health/';
  const { data, error } = useResource(path, health);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  useEffect(() => { if (status) setDirty(false); }, [status]);
  async function save(form: HTMLFormElement) {
    setStatus('');
    const parsed = healthSettings.safeParse(Object.fromEntries(new FormData(form)));
    if (!parsed.success) {
      setProblem('Enter a valid command and health check timings.');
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
    <WaggleStack gap="lg">
      <PageHeader title="Health checks" subtitle={data?.name} />
      {(problem || (error && data)) && <WaggleAlert color="red">{problem || error?.message}</WaggleAlert>}
      {status && <WaggleAlert color="green">{status}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading health checks" rows={1} />}
      {error && !data && (
        <ErrorState title="Health checks could not load" description={error.message}
          onRetry={() => window.location.reload()} />
      )}
      {data && (
        <WaggleCard withBorder>
          <form onChange={() => setDirty(true)} onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
            <WaggleStack>
              <WaggleTextInput name="healthcheck" label="Health check command" maxLength={500}
                defaultValue={data.settings.healthcheck} description="Leave blank to use the image default." />
              {fields.map(([name, label, minimum]) => (
                <WaggleTextInput key={name} name={name} label={label} type="number" min={minimum}
                  required defaultValue={data.settings[name]} />
              ))}
              <FormActions>
                <WaggleButton type="submit" loading={busy}>Save health check</WaggleButton>
              </FormActions>
            </WaggleStack>
          </form>
        </WaggleCard>
      )}
    </WaggleStack>
  );
}

export function Inspection({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/' + bootstrap.id + '/';
  const section = bootstrap.screen;
  const [page, setPage] = useState(Number(new URLSearchParams(location.search).get('page')) || 1);
  const [revision, setRevision] = useState(0);
  const { data, error } = useResource('services/' + bootstrap.id + '/' + section + '/?page=' + page + '&refresh=' + revision, inspection);

  useEffect(() => {
    if (section !== 'logs') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRevision((previous) => previous + 1);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [section]);

  return (
    <WaggleStack gap="lg">
      <PageHeader title={section === 'history' ? 'Deployment history' : section === 'logs' ? 'Runtime logs' : 'Containers'}
        subtitle={data?.name} actions={<WaggleButton component="a" href={base} variant="default">Service overview</WaggleButton>} />
      {error && <WaggleAlert color="red">{error.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading service activity" rows={3} />}
      {(error && !data) && (
        <ErrorState title="This view could not load" description={error.message}
          onRetry={() => setRevision((previous) => previous + 1)} />
      )}
      {data?.output !== undefined && (
        <WaggleCard withBorder>
          <WaggleScrollArea.Autosize mah={640}>
            <WaggleText component="pre" ff="monospace" size="sm">{data.output || 'No runtime logs available.'}</WaggleText>
          </WaggleScrollArea.Autosize>
        </WaggleCard>
      )}
      {data?.tasks?.length === 0 && (
        <EmptyState title="No containers reported"
          description="The service does not currently report any running tasks." />
      )}
      {data?.tasks?.map((task) => (
        <ResourceRow key={task.id} title={task.node} detail={task.id + (task.message ? ' · ' + task.message : '')}
          trailing={<StatusBadge state={task.state} />} />
      ))}
      {data?.items?.length === 0 && (
        <EmptyState title="No deployments yet"
          description="Deploy this service to start a history of images and rolling updates." />
      )}
      {data?.items?.map((job) => (
        <ResourceRow key={job.id} title={job.operation + ' #' + job.id}
          href={base + 'deployments/' + job.id + '/'} detail={job.image}
          trailing={<WaggleGroup>
            <StatusBadge state={job.state_label} />
            {job.state === 'submitted' && job.image && (
              <form method="post" action={base + 'history/' + job.id + '/rollback/'}>
                <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                <WaggleButton type="submit" variant="default">Roll back to this</WaggleButton>
              </form>
            )}
          </WaggleGroup>} />
      ))}
      {!!data?.pages && data.pages > 1 && (
        <WaggleGroup>
          <WaggleButton variant="default" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</WaggleButton>
          <WaggleText size="sm">Page {data.page} of {data.pages}</WaggleText>
          <WaggleButton variant="default" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</WaggleButton>
        </WaggleGroup>
      )}
    </WaggleStack>
  );
}
