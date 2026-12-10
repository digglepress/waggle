import { useState } from 'react';
import { ExternalLink, RefreshCw, Rocket, Square, TerminalSquare } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, request, useResource } from '@/lib/api/client';
import { deploymentSchema, operationSchema, serviceSchema } from '@/lib/api/contracts';
import type { Bootstrap, Operation } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, Fact, KeyValue, LoadingState, MissingState, PageHeader, PartialNotice,
  ProgressMeter, Section, StatusBadge, WaggleAlert, WaggleButton, WaggleCard, WaggleGroup,
  WaggleStack, WaggleText,
} from '@/ui';

const detailSchema = serviceSchema.extend({
  database_engine: z.string(),
  database_host: z.string(),
  cluster_ready: z.boolean(),
  live: z.object({ running: z.number(), desired: z.number() }).nullable(),
});
const queuedSchema = z.object({ deployment: deploymentSchema });

function serviceState(data: z.infer<typeof detailSchema>) {
  if (!data.cluster_ready) return { state: 'unavailable', label: 'Swarm unavailable' };
  if (!data.live) return { state: 'not-deployed', label: 'Not deployed' };
  if (data.live.desired === 0) return { state: 'stopped', label: 'Stopped' };
  const healthy = data.live.running === data.live.desired;
  return {
    state: healthy ? 'running' : data.live.running > 0 ? 'converging' : 'failed',
    label: `${data.live.running} of ${data.live.desired} replicas running`,
  };
}

export function Service({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/';
  const base = '/apps/' + bootstrap.id + '/';
  const { data, error, loading, refreshing, reload } = useResource(path, detailSchema);
  const [actionError, setActionError] = useState('');
  const [pending, setPending] = useState<Operation>();
  const [confirmStop, setConfirmStop] = useState(false);

  async function run(operation: Operation) {
    setActionError('');
    setPending(operation);
    try {
      const body = { operation: operationSchema.parse(operation) };
      const result = await request(path + 'actions/', queuedSchema, undefined, { body, csrf: bootstrap.csrf });
      window.location.assign(base + 'deployments/' + result.deployment.id + '/');
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unable to queue the operation.');
      setPending(undefined);
    }
  }

  const status = data ? serviceState(data) : undefined;
  const scheme = bootstrap.route_tls ? 'https' : 'http';

  return (
    <>
      <PageHeader
        eyebrow={data ? data.project + ' / ' + data.environment : 'Service'}
        title={data?.slug ?? 'Service'}
        description={data && (data.image || data.repository)}
        actions={data && bootstrap.staff && (
          <>
            {!!data.live?.desired && (
              <>
                <WaggleButton variant="default" disabled={!!pending}
                  leftSection={<Square size={14} />} onClick={() => setConfirmStop(true)}>
                  Stop
                </WaggleButton>
                <WaggleButton variant="default" disabled={!!pending}
                  leftSection={<RefreshCw size={14} />} onClick={() => void run('restart')}>
                  Restart
                </WaggleButton>
              </>
            )}
            {!!data.repository && (
              <WaggleButton variant="default" disabled={!!pending} onClick={() => void run('no_cache')}>
                Redeploy without cache
              </WaggleButton>
            )}
            <WaggleButton disabled={!!pending} loading={pending === 'deploy'}
              leftSection={<Rocket size={15} />} onClick={() => void run('deploy')}>
              {data.live ? 'Redeploy' : 'Deploy'}
            </WaggleButton>
          </>
        )}
        meta={status && (
          <>
            <StatusBadge state={status.state} label={status.label} />
            {data?.latest_deployment && (
              <span className="wg-page-meta-item">
                Latest rollout <StatusBadge state={data.latest_deployment.state} label={data.latest_deployment.state_label} />
              </span>
            )}
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {(error && !data) && (error.status === 404
        ? <MissingState description={errorDescription(error)} />
        : <ErrorState title="Service unavailable" description={errorDescription(error)} onRetry={reload} />)}
      {error && data && <PartialNotice onRetry={reload}>Some service data may be out of date.</PartialNotice>}
      {actionError && <WaggleAlert color="red" title="Operation not queued">{actionError}</WaggleAlert>}
      {loading && <LoadingState label="Loading service" />}

      {data && (
        <div className="wg-sidebar-grid">
          <Section title="Overview">
            <WaggleCard>
              <WaggleGroup justify="space-between" align="flex-start" wrap="wrap">
                <div>
                  <WaggleText size="xs" c="dimmed" fw={600}>Replica health</WaggleText>
                  <WaggleText size="xl" fw={700} mt={2}>
                    {data.live ? `${data.live.running} / ${data.live.desired}` : '—'}
                  </WaggleText>
                </div>
                {data.live && data.live.desired > 0 && (
                  <ProgressMeter value={data.live.running} max={data.live.desired} label="Running replicas" />
                )}
              </WaggleGroup>
              {data.live && data.live.running !== data.live.desired && data.live.desired > 0 && (
                <WaggleText size="sm" c="dimmed">
                  Swarm is still converging this service. Deployment logs show the current step.
                </WaggleText>
              )}
              {data.latest_deployment && (
                <WaggleGroup>
                  <WaggleButton component="a" href={base + 'deployments/' + data.latest_deployment.id + '/'} variant="default" size="xs">
                    Open deployment #{data.latest_deployment.id}
                  </WaggleButton>
                  <WaggleButton component="a" href={base + 'history/'} variant="default" size="xs">
                    All deployments
                  </WaggleButton>
                </WaggleGroup>
              )}
            </WaggleCard>

            <WaggleCard>
              <SectionHeaderRow title="Configuration" />
              <KeyValue>
                <Fact label="Image">{data.image || data.repository || '—'}</Fact>
                <Fact label="Container port">{data.port}</Fact>
                <Fact label="Project">{data.project}</Fact>
                <Fact label="Environment">{data.environment}</Fact>
                {data.database_engine && <Fact label="Database engine">{data.database_engine}</Fact>}
                {data.database_host && <Fact label="Private address"><code>{data.database_host}:{data.port}</code></Fact>}
                {data.tags.length > 0 && <Fact label="Tags">{data.tags.join(', ')}</Fact>}
              </KeyValue>

              <div>
                <span className="wg-help">Domains</span>
                {data.domains.length === 0 ? (
                  <p className="wg-help">No domains are routed to this service yet.</p>
                ) : (
                  <div className="wg-domain-list" style={{ marginTop: 6 }}>
                    {data.domains.map((domain) => (
                      <span className="wg-domain" key={domain}>
                        <span>{domain}</span>
                        <a href={scheme + '://' + domain} target="_blank" rel="noreferrer"
                          aria-label={`Open ${domain}`}>
                          Open <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </WaggleCard>
          </Section>

          <Section title="Operations" hint="Changes are queued as deployments and can be followed in real time.">
            <WaggleCard>
              <WaggleStack gap="sm">
                <WaggleButton disabled={!!pending} loading={pending === 'deploy'} onClick={() => void run('deploy')}
                  leftSection={<Rocket size={15} />}>
                  {data.live ? 'Deploy a fresh revision' : 'Deploy this service'}
                </WaggleButton>
                {!!data.live?.desired && (
                  <WaggleButton variant="default" disabled={!!pending} onClick={() => void run('restart')}>
                    Restart replicas
                  </WaggleButton>
                )}
                {!!data.repository && (
                  <WaggleButton variant="default" disabled={!!pending} onClick={() => void run('no_cache')}>
                    Rebuild without cache
                  </WaggleButton>
                )}
                <WaggleButton component="a" href={base + 'terminal/'} variant="default"
                  leftSection={<TerminalSquare size={15} />}>
                  Open terminal
                </WaggleButton>
              </WaggleStack>
            </WaggleCard>
            <WaggleCard>
              <SectionHeaderRow title="Danger zone" />
              <WaggleText size="sm" c="dimmed">
                Stopping keeps the service definition and its volumes. Deleting the service is permanent.
              </WaggleText>
              <WaggleGroup>
                <WaggleButton variant="default" disabled={!!pending} onClick={() => setConfirmStop(true)}>Stop service</WaggleButton>
                <WaggleButton component="a" href={base + (data.database_engine ? 'webhooks/' : 'delete/')} variant="default" color="red">
                  {data.database_engine ? 'Manage webhooks' : 'Delete service'}
                </WaggleButton>
              </WaggleGroup>
            </WaggleCard>
          </Section>
        </div>
      )}

      <ConfirmDialog
        opened={confirmStop}
        onClose={() => setConfirmStop(false)}
        onConfirm={() => { setConfirmStop(false); void run('stop'); }}
        title="Stop this service?"
        confirmLabel="Stop service"
        busy={pending === 'stop'}
        description={data && (
          <span>
            Swarm will stop all replicas of <strong>{data.slug}</strong> and pause its routing.
            The service definition, environment variables, and volumes are kept, so you can deploy again later.
          </span>
        )}
      />
    </>
  );
}

function SectionHeaderRow({ title }: { title: string }) {
  return <h2 className="wg-card-title">{title}</h2>;
}
