import { useEffect, useState } from 'react';
import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import { PageHeader, WaggleAlert, WaggleBadge, WaggleButton, WaggleCard, WaggleScrollArea, WaggleStack, WaggleText } from '@/ui';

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
  const { data, error } = useResource(resource, schema);
  const [output, setOutput] = useState('');
  const [status, setStatus] = useState('');
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!data) return;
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
    <WaggleStack gap="lg">
      <PageHeader title={data ? data.service + ' · ' + data.operation_label + ' #' + data.id : 'Deployment'}
        actions={<WaggleButton component="a" href={base} variant="default">Service overview</WaggleButton>} />
      {(error || data?.error) && <WaggleAlert color="red">{error || data?.error}</WaggleAlert>}
      {data && (
        <WaggleCard withBorder>
          <WaggleStack gap="sm">
            <WaggleBadge>{status || data.state_label}</WaggleBadge>
            {reconnecting && <WaggleText size="sm">Reconnecting to deployment logs…</WaggleText>}
            <WaggleScrollArea.Autosize mah={560}>
              <WaggleText component="pre" ff="monospace" size="sm"
                aria-label="Deployment log">{output || 'Waiting for deployment log output.'}</WaggleText>
            </WaggleScrollArea.Autosize>
          </WaggleStack>
        </WaggleCard>
      )}
    </WaggleStack>
  );
}
