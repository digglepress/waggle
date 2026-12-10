import { useState } from 'react';
import { ExternalLink, FileText, FolderOpen, RefreshCw, Rocket, Sliders, Square, TerminalSquare } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, request, useResource } from '@/lib/api/client';
import { deploymentSchema, operationSchema, serviceSchema } from '@/lib/api/contracts';
import type { Bootstrap, Operation } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, Fact, KeyValue, LoadingState, MissingState, PageHeader, PartialNotice,
  ProgressMeter, ReplicaGauge, Section, StatusBadge, WaggleAlert, WaggleButton, WaggleCard,
  WaggleGroup, WaggleStack, WaggleText,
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
    if (pending) return;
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
  const kindLabel = data?.database_engine
    ? 'Managed database'
    : data?.repository
      ? 'Git service'
      : 'Container image';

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
                <WaggleButton
                  variant="default"
                  disabled={!!pending}
                  leftSection={<Square size={14} strokeWidth={1.75} />}
                  onClick={() => setConfirmStop(true)}
                >
                  Stop
                </WaggleButton>
                <WaggleButton
                  variant="default"
                  disabled={!!pending}
                  leftSection={<RefreshCw size={14} strokeWidth={1.75} />}
                  onClick={() => void run('restart')}
                >
                  Restart
                </WaggleButton>
              </>
            )}
            <WaggleButton
              disabled={!!pending}
              loading={pending === 'deploy'}
              leftSection={<Rocket size={15} strokeWidth={1.75} />}
              onClick={() => void run('deploy')}
            >
              {data.live ? 'Redeploy' : 'Deploy'}
            </WaggleButton>
          </>
        )}
        meta={status && (
          <>
            <StatusBadge state={status.state} label={status.label} />
            <span className="wg-badge">{kindLabel}</span>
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
          <Section title="Runtime & configuration">
            <WaggleCard>
              <WaggleGroup justify="space-between" align="center" wrap="wrap">
                <div>
                  <WaggleText size="xs" c="dimmed" fw={600}>Replica health</WaggleText>
                  <div style={{ marginTop: 4 }}>
                    {data.live
                      ? <ReplicaGauge running={data.live.running} desired={data.live.desired} />
                      : <span className="wg-gauge-ratio">—</span>}
                  </div>
                </div>
                {data.live && data.live.desired > 0 && (
                  <div style={{ minWidth: 160, flex: '0 1 220px' }}>
                    <ProgressMeter value={data.live.running} max={data.live.desired} label="Running replicas" />
                  </div>
                )}
              </WaggleGroup>
              {data.live && data.live.running !== data.live.desired && data.live.desired > 0 && (
                <WaggleText size="sm" c="dimmed">
                  Swarm is converging this service. Deployment logs show the active pull or task step.
                </WaggleText>
              )}
              <WaggleGroup>
                {data.latest_deployment && (
                  <WaggleButton component="a" href={base + 'deployments/' + data.latest_deployment.id + '/'} variant="default" size="xs">
                    Open deployment #{data.latest_deployment.id}
                  </WaggleButton>
                )}
                <WaggleButton component="a" href={base + 'history/'} variant="default" size="xs">
                  All deployments
                </WaggleButton>
                {bootstrap.staff && (
                  <WaggleButton component="a" href={base + 'logs/'} variant="default" size="xs" leftSection={<FileText size={14} strokeWidth={1.75} />}>
                    Runtime logs
                  </WaggleButton>
                )}
              </WaggleGroup>
            </WaggleCard>

            <WaggleCard>
              <h2 className="wg-card-title">Specification</h2>
              <KeyValue>
                <Fact label="Image / source"><code>{data.image || data.repository || '—'}</code></Fact>
                <Fact label="Container port"><span className="wg-mono">{data.port}</span></Fact>
                <Fact label="Project">{data.project}</Fact>
                <Fact label="Environment">{data.environment}</Fact>
                {data.database_engine && <Fact label="Database engine">{data.database_engine}</Fact>}
                {data.database_host && <Fact label="Private address"><code>{data.database_host}:{data.port}</code></Fact>}
                {data.tags.length > 0 && <Fact label="Tags">{data.tags.join(', ')}</Fact>}
              </KeyValue>

              <div>
                <span className="wg-help">Domains & ingress routes</span>
                {data.domains.length === 0 ? (
                  <p className="wg-help" style={{ margin: '4px 0 0' }}>No domains are routed to this service yet.</p>
                ) : (
                  <div className="wg-domain-list" style={{ marginTop: 6 }}>
                    {data.domains.map((domain) => (
                      <span className="wg-domain" key={domain}>
                        <span className="wg-help">{scheme.toUpperCase()}</span>
                        <span>{domain}</span>
                        <a href={scheme + '://' + domain} target="_blank" rel="noreferrer" aria-label={`Open ${domain}`}>
                          Open <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
                        </a>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </WaggleCard>
          </Section>

          <Section title="Operations" hint="Changes queue a deployment and stream output in real time.">
            <WaggleCard>
              <WaggleStack gap="sm">
                {bootstrap.staff && (
                  <>
                    <WaggleButton
                      disabled={!!pending}
                      loading={pending === 'deploy'}
                      onClick={() => void run('deploy')}
                      leftSection={<Rocket size={15} strokeWidth={1.75} />}
                    >
                      {data.live ? 'Deploy fresh revision' : 'Deploy this service'}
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
                    <WaggleGroup grow>
                      <WaggleButton
                        component="a"
                        href={base + 'terminal/'}
                        variant="default"
                        size="xs"
                        leftSection={<TerminalSquare size={14} strokeWidth={1.75} />}
                      >
                        Terminal
                      </WaggleButton>
                      <WaggleButton
                        component="a"
                        href={base + 'files/'}
                        variant="default"
                        size="xs"
                        leftSection={<FolderOpen size={14} strokeWidth={1.75} />}
                      >
                        Files
                      </WaggleButton>
                      <WaggleButton
                        component="a"
                        href={base + 'variables/'}
                        variant="default"
                        size="xs"
                        leftSection={<Sliders size={14} strokeWidth={1.75} />}
                      >
                        Variables
                      </WaggleButton>
                    </WaggleGroup>
                  </>
                )}
              </WaggleStack>
            </WaggleCard>

            {bootstrap.staff && (
              <section className="wg-card wg-card--danger">
                <h2 className="wg-card-title">Danger zone</h2>
                <WaggleText size="sm" c="dimmed">
                  Stopping scales replicas to zero while keeping variables and volumes. Deleting the service cannot be undone.
                </WaggleText>
                <WaggleGroup>
                  <WaggleButton variant="default" disabled={!!pending} onClick={() => setConfirmStop(true)}>
                    Stop service
                  </WaggleButton>
                  <WaggleButton
                    component="a"
                    href={base + (data.database_engine ? 'webhooks/' : 'delete/')}
                    variant="default"
                    color="red"
                  >
                    {data.database_engine ? 'Manage webhooks' : 'Delete service'}
                  </WaggleButton>
                </WaggleGroup>
              </section>
            )}
          </Section>
        </div>
      )}

      <ConfirmDialog
        opened={confirmStop}
        onClose={() => setConfirmStop(false)}
        onConfirm={() => { setConfirmStop(false); void run('stop'); }}
        title={`Stop ${data?.slug ?? 'service'}?`}
        confirmLabel="Stop service"
        busy={pending === 'stop'}
        description={data && (
          <span>
            Swarm will stop all running replicas of <strong>{data.slug}</strong> and pause incoming traffic.
            Configuration, environment variables, and persistent volumes are preserved.
          </span>
        )}
      />
    </>
  );
}
