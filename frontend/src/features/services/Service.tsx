import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { deploymentSchema, operationSchema, serviceSchema } from '@/lib/api/contracts';
import type { Bootstrap, Operation } from '@/lib/api/contracts';
import {
  PageHeader, WaggleAlert, WaggleBadge, WaggleButton, WaggleCard, WaggleGroup, WaggleModal,
  WaggleSkeleton, WaggleStack, WaggleText,
} from '@/ui';

const detailSchema = serviceSchema.extend({
  database_engine: z.string(),
  database_host: z.string(),
  cluster_ready: z.boolean(),
  live: z.object({ running: z.number(), desired: z.number() }).nullable(),
});
const queuedSchema = z.object({ deployment: deploymentSchema });

export function Service({ bootstrap }: { bootstrap: Bootstrap }) {
  const path = 'services/' + bootstrap.id + '/';
  const base = '/apps/' + bootstrap.id + '/';
  const { data, error } = useResource(path, detailSchema);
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

  const links = [
    ['Configuration', 'edit/'], ['Health checks', 'health-checks/'], ['Variables', 'variables/'],
    ['Volumes', 'volumes/'], ['Deployments', 'history/'], ['Logs', 'logs/'],
    ['Terminal', 'terminal/'], ['Files', 'files/'], ['Containers', 'containers/'],
    ...(data?.database_engine ? [['Backups', 'backups/'], ['Webhooks', 'webhooks/']]
      : [['Domains', 'domains/'], ['Delete service', 'delete/']]),
  ];

  return (
    <WaggleStack gap="lg">
      <PageHeader title={data?.slug ?? 'Service'} subtitle={data && (data.image || data.repository)} actions={
        data && bootstrap.staff && (
          <WaggleGroup gap="xs">
            {!!data.live?.desired && (
              <>
                <WaggleButton variant="default" disabled={!!pending} onClick={() => setConfirmStop(true)}>Stop</WaggleButton>
                <WaggleButton variant="default" disabled={!!pending} onClick={() => void run('restart')}>Restart</WaggleButton>
              </>
            )}
            {data.repository && (
              <WaggleButton variant="default" disabled={!!pending} onClick={() => void run('no_cache')}>Redeploy without cache</WaggleButton>
            )}
            <WaggleButton disabled={!!pending} loading={pending === 'deploy'} onClick={() => void run('deploy')}>
              {data.live ? 'Redeploy' : 'Deploy'}
            </WaggleButton>
          </WaggleGroup>
        )
      } />
      {(error || actionError) && <WaggleAlert color="red">{error || actionError}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} aria-label="Loading service" />}
      {data && (
        <WaggleCard withBorder>
          <WaggleStack>
            <WaggleGroup>
              <WaggleBadge>
                {data.live ? (data.live.desired ? data.live.running + '/' + data.live.desired + ' running' : 'Stopped')
                  : data.cluster_ready ? 'Not deployed' : 'Swarm unavailable'}
              </WaggleBadge>
              <WaggleText size="sm">{data.project} / {data.environment}</WaggleText>
            </WaggleGroup>
            {data.database_host && <WaggleText size="sm">Private address {data.database_host}:{data.port}</WaggleText>}
            {data.domains.length > 0 && <WaggleText size="sm">{data.domains.join(', ')}</WaggleText>}
            {bootstrap.staff && (
              <WaggleGroup component="nav" aria-label="Service management">
                {links.map(([title, url]) => (
                  <WaggleButton key={url} component="a" href={base + url} variant="default">{title}</WaggleButton>
                ))}
              </WaggleGroup>
            )}
          </WaggleStack>
        </WaggleCard>
      )}
      <WaggleModal opened={confirmStop} onClose={() => setConfirmStop(false)} title="Stop service?">
        <WaggleStack>
          <WaggleText>Swarm will stop all replicas and keep the service’s volumes.</WaggleText>
          <WaggleGroup justify="end">
            <WaggleButton variant="default" onClick={() => setConfirmStop(false)}>Cancel</WaggleButton>
            <WaggleButton color="red" onClick={() => { setConfirmStop(false); void run('stop'); }}>Stop service</WaggleButton>
          </WaggleGroup>
        </WaggleStack>
      </WaggleModal>
    </WaggleStack>
  );
}
