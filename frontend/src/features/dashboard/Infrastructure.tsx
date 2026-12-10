import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, ResourceRow, WaggleAlert, WaggleBadge, WaggleButton, WaggleCard,
  WaggleGroup, WaggleSimpleGrid, WaggleSkeleton, WaggleStack, WaggleText, WaggleTitle,
} from '@/ui';

const cluster = z.object({
  ready: z.boolean(),
  nodes: z.array(z.object({
    id: z.string(), hostname: z.string(), role: z.string(), state: z.string(), availability: z.string(),
  })),
  services: z.array(z.object({ name: z.string(), running: z.number(), desired: z.number() })),
});
const servers = z.array(z.object({ id: z.number(), name: z.string(), status: z.string(), is_local: z.boolean() }));

export function Cluster() {
  const { data, error } = useResource('cluster/', cluster);
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Cluster" subtitle="Live Docker Swarm state" />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} aria-label="Loading cluster" />}
      {data && (
        <>
          {!data.ready && <WaggleAlert color="yellow">Swarm status is unavailable.</WaggleAlert>}
          <WaggleSimpleGrid cols={{ base: 1, lg: 2 }}>
            <WaggleStack>
              <WaggleTitle order={2} size="h3">Nodes</WaggleTitle>
              {data.nodes.length === 0 && <WaggleText size="sm">No nodes reported.</WaggleText>}
              {data.nodes.map((node) => (
                <WaggleCard key={node.id} withBorder>
                  <WaggleGroup justify="space-between">
                    <WaggleStack gap={2}>
                      <WaggleText fw={650}>{node.hostname}</WaggleText>
                      <WaggleText size="sm">{node.role} · {node.availability}</WaggleText>
                    </WaggleStack>
                    <WaggleBadge color={node.state === 'ready' ? 'green' : 'gray'}>{node.state}</WaggleBadge>
                  </WaggleGroup>
                </WaggleCard>
              ))}
            </WaggleStack>
            <WaggleStack>
              <WaggleTitle order={2} size="h3">Swarm services</WaggleTitle>
              {data.services.length === 0 && <WaggleText size="sm">No services reported.</WaggleText>}
              {data.services.map((service) => (
                <WaggleCard key={service.name} withBorder>
                  <WaggleGroup justify="space-between">
                    <WaggleText size="sm">{service.name}</WaggleText>
                    <WaggleBadge>{service.running}/{service.desired} running</WaggleBadge>
                  </WaggleGroup>
                </WaggleCard>
              ))}
            </WaggleStack>
          </WaggleSimpleGrid>
        </>
      )}
    </WaggleStack>
  );
}

export function Servers({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error } = useResource('servers/', servers);
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Servers" actions={bootstrap.staff && (
        <WaggleButton component="a" href="/servers/add/">Add server</WaggleButton>
      )} />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} aria-label="Loading servers" />}
      {data?.length === 0 && <WaggleText size="sm">No registered servers.</WaggleText>}
      {data?.map((server) => {
        const status = <WaggleBadge color={server.status === 'ready' ? 'green' : 'gray'}>{server.status}</WaggleBadge>;
        return bootstrap.staff ? (
          <ResourceRow key={server.id} title={server.name} href={'/servers/' + server.id + '/'}
            detail={server.is_local ? 'Control plane' : undefined} trailing={status} />
        ) : (
          <WaggleCard key={server.id} withBorder>
            <WaggleGroup justify="space-between"><WaggleText>{server.name}</WaggleText>{status}</WaggleGroup>
          </WaggleCard>
        );
      })}
    </WaggleStack>
  );
}
