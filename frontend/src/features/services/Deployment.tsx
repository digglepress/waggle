import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { ArrowLeft, WifiOff } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConsoleView, ErrorState, LoadingState, PageHeader, PhaseStepper, StatusBadge, BumbleCDAlert,
  BumbleCDButton, type PhaseStep,
} from '@/ui';

const schema = deploymentSchema.extend({
  service: z.string(),
  operation_label: z.string(),
  error: z.string(),
});
const logLine = z.string();
const logLimit = 64 * 1024;

function deploymentPhases(state: string): PhaseStep[] {
  const normalized = state.trim().toLowerCase();
  const failed = normalized === 'failed' || normalized === 'error' || normalized === 'cancelled';
  const done = normalized === 'submitted' || normalized === 'deployed' || normalized === 'completed' || normalized === 'ready' || normalized === 'success';
  const converging = normalized === 'waiting' || normalized === 'converging' || normalized === 'deploying' || normalized === 'updating';
  const preparing = normalized === 'preparing' || normalized === 'building' || normalized === 'starting';

  return [
    { key: 'queued', label: 'Queued', state: done || converging || preparing ? 'done' : failed ? 'done' : 'active' },
    { key: 'prepare', label: 'Prepare / Build', state: done || converging ? 'done' : preparing ? 'active' : failed ? 'failed' : 'pending' },
    { key: 'converge', label: 'Swarm rollout', state: done ? 'done' : converging ? 'active' : failed ? 'failed' : 'pending' },
    { key: 'final', label: failed ? 'Failed' : 'Deployed', state: done ? 'done' : failed ? 'failed' : 'pending' },
  ];
}

export function Deployment({ bootstrap }: { bootstrap: Bootstrap }) {
  const resource = 'services/' + bootstrap.id + '/deployments/' + bootstrap.jobId + '/';
  const base = '/apps/' + bootstrap.id + '/';
  const stream = base + 'deployments/' + bootstrap.jobId + '/stream/';
  const { data, error, loading, reload } = useResource(resource, schema);
  const [output, setOutput] = useState('');
  const [status, setStatus] = useState('');
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!data) return undefined;
    const events = new EventSource(stream);
    events.onopen = () => setReconnecting(false);
    events.onerror = () => setReconnecting(true);
    const read = (event: MessageEvent<string>) => logLine.safeParse(JSON.parse(event.data));
    events.onmessage = (event: MessageEvent<string>) => {
      const line = read(event);
      if (line.success) setOutput((previous) => (previous + line.data + '\n').slice(-logLimit));
    };
    events.addEventListener('done', (event: MessageEvent<string>) => {
      const done = read(event);
      if (done.success) setStatus(done.data);
      events.close();
    });
    return () => events.close();
  }, [data, stream]);

  const effectiveState = status || data?.state || 'queued';

  return (
    <>
      <PageHeader
        eyebrow={data ? 'Deployment #' + data.id : 'Deployment'}
        title={data ? data.service + ' · ' + data.operation_label : 'Deployment'}
        description={data ? 'Live rollout output from the Swarm control plane.' : undefined}
        actions={
          <BumbleCDButton component={Link} to={base} variant="default" leftSection={<ArrowLeft size={15} strokeWidth={1.75} />}>
            Back to service
          </BumbleCDButton>
        }
        meta={data && (
          <span className="wg-page-meta-item">
            <StatusBadge state={effectiveState} label={status || data.state_label} />
          </span>
        )}
      />

      {error && !data && <ErrorState title="Deployment unavailable" description={errorDescription(error)} onRetry={reload} />}
      {error && data && <BumbleCDAlert color="red" title="Live updates stopped">{errorDescription(error)}</BumbleCDAlert>}
      {(data?.error || status === 'failed') && (
        <BumbleCDAlert color="red" title="Deployment failed">
          {data?.error || 'Swarm could not bring the service to its desired state. Review the log output below.'}
        </BumbleCDAlert>
      )}
      {reconnecting && (
        <BumbleCDAlert color="yellow" icon={<WifiOff size={16} strokeWidth={1.75} />}>
          Reconnecting to deployment logs. Output may pause briefly.
        </BumbleCDAlert>
      )}
      {loading && <LoadingState label="Loading deployment" rows={2} />}

      {data && (
        <>
          <PhaseStepper steps={deploymentPhases(effectiveState)} label="Deployment phases" />
          <ConsoleView
            title="Rollout log"
            meta={`#${data.id} · ${status ? 'complete' : 'live stream'}`}
            content={output}
            emptyText="Waiting for deployment log output…"
            label="Deployment log"
            size="tall"
            filterable
          />
        </>
      )}
    </>
  );
}
