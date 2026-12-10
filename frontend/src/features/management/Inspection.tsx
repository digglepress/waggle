import { useEffect, useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, ResourceRow, WaggleAlert, WaggleBadge, WaggleButton, WaggleCard, WaggleGroup,
  WaggleScrollArea, WaggleStack, WaggleText, WaggleTextInput,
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
      {(problem || error) && <WaggleAlert color="red">{problem || error}</WaggleAlert>}
      {status && <WaggleAlert color="green">{status}</WaggleAlert>}
      {data && (
        <WaggleCard withBorder>
          <form onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
            <WaggleStack>
              <WaggleTextInput name="healthcheck" label="Health check command" maxLength={500}
                defaultValue={data.settings.healthcheck} description="Leave blank to use the image default." />
              {fields.map(([name, label, minimum]) => (
                <WaggleTextInput key={name} name={name} label={label} type="number" min={minimum}
                  required defaultValue={data.settings[name]} />
              ))}
              <WaggleButton type="submit" loading={busy}>Save health check</WaggleButton>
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
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {data?.output !== undefined && (
        <WaggleCard withBorder>
          <WaggleScrollArea.Autosize mah={640}>
            <WaggleText component="pre" ff="monospace" size="sm">{data.output || 'No runtime logs available.'}</WaggleText>
          </WaggleScrollArea.Autosize>
        </WaggleCard>
      )}
      {data?.tasks?.length === 0 && <WaggleText size="sm">No containers reported.</WaggleText>}
      {data?.tasks?.map((task) => (
        <WaggleCard key={task.id} withBorder>
          <WaggleGroup justify="space-between">
            <WaggleStack gap={3}>
              <WaggleText fw={650}>{task.node}</WaggleText>
              <WaggleText size="sm">{task.id}</WaggleText>
              {task.message && <WaggleText size="sm">{task.message}</WaggleText>}
            </WaggleStack>
            <WaggleBadge>{task.state}</WaggleBadge>
          </WaggleGroup>
        </WaggleCard>
      ))}
      {data?.items?.length === 0 && <WaggleText size="sm">No deployments yet.</WaggleText>}
      {data?.items?.map((job) => (
        <ResourceRow key={job.id} title={job.operation + ' #' + job.id}
          href={base + 'deployments/' + job.id + '/'} detail={job.image}
          trailing={<WaggleGroup>
            <WaggleBadge>{job.state_label}</WaggleBadge>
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
