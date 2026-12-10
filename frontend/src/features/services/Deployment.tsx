import { useEffect, useState } from 'react';
import { ArrowLeft, WifiOff } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, LoadingState, PageHeader, StatusBadge, WaggleAlert, WaggleButton, WaggleCard,
  WaggleGroup, WaggleText,
} from '@/ui';

const schema = deploymentSchema.extend({
  service: z.string(),
  operation_label: z.string(),
  error: z.string(),
});
const logLine = z.string();
const logLimit = 64 * 1024;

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

  return (
    <>
      <PageHeader
        eyebrow={data ? 'Deployment #' + data.id : 'Deployment'}
        title={data ? data.service + ' · ' + data.operation_label : 'Deployment'}
        description={data ? 'Live rollout output from the Swarm control plane.' : undefined}
        actions={<WaggleButton component="a" href={base} variant="default" leftSection={<ArrowLeft size={15} />}>Back to service</WaggleButton>}
        meta={data && (
          <span className="wg-page-meta-item">
            <StatusBadge state={data.state} label={status || data.state_label} />
          </span>
        )}
      />

      {error && !data && <ErrorState title="Deployment unavailable" description={errorDescription(error)} onRetry={reload} />}
      {error && data && <WaggleAlert color="red" title="Live updates stopped">{errorDescription(error)}</WaggleAlert>}
      {(data?.error || status === 'failed') && (
        <WaggleAlert color="red" title="Deployment failed">
          {data?.error || 'Swarm could not bring the service to its desired state. Review the log output below.'}
        </WaggleAlert>
      )}
      {loading && <LoadingState label="Loading deployment" rows={2} />}

      {data && (
        <WaggleCard>
          <WaggleGroup justify="space-between" align="center" wrap="wrap">
            <WaggleText size="sm" fw={650}>Rollout log</WaggleText>
            <WaggleText size="xs" c="dimmed">Streaming while the deployment is active.</WaggleText>
          </WaggleGroup>
          {reconnecting && (
            <WaggleAlert color="yellow" icon={<WifiOff size={16} />}>
              Reconnecting to deployment logs. Output may pause briefly.
            </WaggleAlert>
          )}
          <pre className="wg-console" data-size="tall" tabIndex={0} aria-label="Deployment log">
            {output || 'Waiting for deployment log output…'}
          </pre>
        </WaggleCard>
      )}
    </>
  );
}
