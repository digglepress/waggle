import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { ExternalLink, FileText, FolderOpen, RefreshCw, Sliders, Square, TerminalSquare } from 'lucide-react';
import { z } from 'zod';

import { Events, eventsSchema, Recovery, runtimeSchema, useRuntimeRefresh } from './Runtime';
import { errorDescription, request, useResource } from '@/lib/api/client';
import { deploymentSchema, operationSchema, serviceSchema } from '@/lib/api/contracts';
import type { Bootstrap, Operation } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, Fact, KeyValue, LoadingState, MissingState, PageHeader, PartialNotice,
  ProgressMeter, ReplicaGauge, Section, StatusBadge, BumbleCDAlert, BumbleCDButton, BumbleCDCard,
  BumbleCDGroup, BumbleCDStack, BumbleCDText,
} from '@/ui';

const detailSchema = serviceSchema.extend({
  runtime: runtimeSchema.optional(), events: eventsSchema.optional(),
  database_engine: z.string(),
  database_host: z.string(),
  cluster_ready: z.boolean(),
  route_tls: z.boolean(),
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
  const navigate = useNavigate();
  const path = 'services/' + bootstrap.id + '/';
  const base = '/apps/' + bootstrap.id + '/';
  const { data, error, loading, refreshing, reload } = useResource(path, detailSchema);
  useRuntimeRefresh(!!data?.runtime && !refreshing, reload);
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
      void navigate(base + 'deployments/' + result.deployment.id + '/');
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unable to queue the operation.');
      setPending(undefined);
    }
  }

  const status = data ? serviceState(data) : undefined;
  const scheme = data?.route_tls ? 'https' : 'http';
  const kindLabel = data?.database_engine
    ? 'Managed database'
    : data?.repository
      ? 'Git service'
      : 'Container image';

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow={data ? data.project + ' / ' + data.environment : 'Service'}
        title={data?.slug ?? 'Service'}
        description={data && (data.image || data.repository)}
        actions={data && bootstrap.staff && (
          <>
            {bootstrap.stackPermissions?.includes('create') && bootstrap.stackPermissions.includes('view') &&
              <BumbleCDButton component={Link} to={'/stacks/save/' + data.id + '/'} variant="default">Save as Stack</BumbleCDButton>}
            {data.domains[0] && <BumbleCDButton component="a" href={scheme + '://' + data.domains[0]} target="_blank" rel="noreferrer">Open service</BumbleCDButton>}
            {!!data.live?.desired && (
              <>
                <BumbleCDButton
                  variant="default"
                  disabled={!!pending}
                  leftSection={<Square size={14} strokeWidth={1.75} />}
                  onClick={() => setConfirmStop(true)}
                >
                  Stop
                </BumbleCDButton>
                <BumbleCDButton
                  variant="default"
                  disabled={!!pending}
                  leftSection={<RefreshCw size={14} strokeWidth={1.75} />}
                  onClick={() => void run('restart')}
                >
                  Restart
                </BumbleCDButton>
              </>
            )}
            <BumbleCDButton
              disabled={!!pending}
              loading={pending === 'deploy'}
              onClick={() => void run('deploy')}
            >
              {data.live ? 'Redeploy' : 'Deploy'}
            </BumbleCDButton>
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
      {actionError && <BumbleCDAlert color="red" title="Operation not queued">{actionError}</BumbleCDAlert>}
      {loading && <LoadingState label="Loading service" />}

      {data && (
        <div className="wg-sidebar-grid">
          <Section title="Runtime & configuration">
            {data.runtime && <Recovery key={data.id} runtime={data.runtime} path={path} csrf={bootstrap.csrf} reload={reload} />}
            <BumbleCDCard>
              <BumbleCDGroup justify="space-between" align="center" wrap="wrap">
                <div>
                  <BumbleCDText size="xs" fw={600}>Replica health</BumbleCDText>
                  <div className="wg-replica-gauge">
                    {data.live
                      ? <ReplicaGauge running={data.live.running} desired={data.live.desired} />
                      : <span className="wg-gauge-ratio">—</span>}
                  </div>
                </div>
                {data.live && data.live.desired > 0 && (
                  <div className="wg-service-progress">
                    <ProgressMeter value={data.live.running} max={data.live.desired} label="Running replicas" />
                  </div>
                )}
              </BumbleCDGroup>
              {data.live && data.live.running !== data.live.desired && data.live.desired > 0 && (
                <BumbleCDText size="sm">
                  Swarm is converging this service. Deployment logs show the active pull or task step.
                </BumbleCDText>
              )}
              <BumbleCDGroup>
                {data.latest_deployment && (
                  <BumbleCDButton component={Link} to={base + 'deployments/' + data.latest_deployment.id + '/'} variant="default" size="xs">
                    Open deployment #{data.latest_deployment.id}
                  </BumbleCDButton>
                )}
                <BumbleCDButton component={Link} to={base + 'history/'} variant="default" size="xs">
                  All deployments
                </BumbleCDButton>
                {bootstrap.staff && (
                  <BumbleCDButton component={Link} to={base + 'logs/'} variant="default" size="xs" leftSection={<FileText size={14} strokeWidth={1.75} />}>
                    Runtime logs
                  </BumbleCDButton>
                )}
              </BumbleCDGroup>
            </BumbleCDCard>

            <BumbleCDCard>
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
                  <p className="wg-help wg-no-domains">No domains are routed to this service yet.</p>
                ) : (
                  <div className="wg-domain-list wg-domain-list--spaced">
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
            </BumbleCDCard>
          </Section>

          <Section title="Operations" hint="Changes queue a deployment and stream output in real time.">
            <BumbleCDCard>
              <BumbleCDStack gap="sm">
                {bootstrap.staff && (
                  <>
                    <BumbleCDButton
                      disabled={!!pending}
                      loading={pending === 'deploy'}
                      onClick={() => void run('deploy')}
                    >
                      {data.live ? 'Deploy fresh revision' : 'Deploy this service'}
                    </BumbleCDButton>
                    {!!data.live?.desired && (
                      <BumbleCDButton variant="default" disabled={!!pending} onClick={() => void run('restart')}>
                        Restart replicas
                      </BumbleCDButton>
                    )}
                    {!!data.repository && (
                      <BumbleCDButton variant="default" disabled={!!pending} onClick={() => void run('no_cache')}>
                        Rebuild without cache
                      </BumbleCDButton>
                    )}
                    <BumbleCDGroup grow>
                      <BumbleCDButton
                        component={Link}
                        to={base + 'terminal/'}
                        variant="default"
                        size="xs"
                        leftSection={<TerminalSquare size={14} strokeWidth={1.75} />}
                      >
                        Terminal
                      </BumbleCDButton>
                      <BumbleCDButton
                        component={Link}
                        to={base + 'files/'}
                        variant="default"
                        size="xs"
                        leftSection={<FolderOpen size={14} strokeWidth={1.75} />}
                      >
                        Files
                      </BumbleCDButton>
                      <BumbleCDButton
                        component={Link}
                        to={base + 'variables/'}
                        variant="default"
                        size="xs"
                        leftSection={<Sliders size={14} strokeWidth={1.75} />}
                      >
                        Variables
                      </BumbleCDButton>
                    </BumbleCDGroup>
                  </>
                )}
              </BumbleCDStack>
            </BumbleCDCard>

            {bootstrap.staff && (
              <section className="wg-card wg-card--danger">
                <h2 className="wg-card-title">Danger zone</h2>
                <BumbleCDText size="sm">
                  Stopping scales replicas to zero while keeping variables and volumes. Deleting the service cannot be undone.
                </BumbleCDText>
                <BumbleCDGroup>
                  <BumbleCDButton variant="default" disabled={!!pending} onClick={() => setConfirmStop(true)}>
                    Stop service
                  </BumbleCDButton>
                  <BumbleCDButton
                    component={Link}
                    to={base + (data.database_engine ? 'webhooks/' : 'delete/')}
                    variant="default"
                    color="red"
                  >
                    {data.database_engine ? 'Manage webhooks' : 'Delete service'}
                  </BumbleCDButton>
                </BumbleCDGroup>
              </section>
            )}
          </Section>
        </div>
      )}

      {data?.events && <Events events={data.events} />}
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
    </BumbleCDStack>
  );
}
