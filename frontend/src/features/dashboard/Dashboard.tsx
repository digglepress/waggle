import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import {
  PageHeader, ResourceRow, WaggleAlert, WaggleBadge, WaggleCard, WaggleSimpleGrid,
  WaggleSkeleton, WaggleStack, WaggleText, WaggleTitle,
} from '@/ui';

const overviewSchema = z.object({
  cluster_ready: z.boolean(),
  projects: z.number(),
  services: z.number(),
  nodes_ready: z.number(),
  nodes_total: z.number(),
  servers: z.array(z.object({ id: z.number(), name: z.string(), status: z.string() })),
  deployments: z.array(deploymentSchema.extend({ service_id: z.number(), service: z.string() })),
});

export function Dashboard() {
  const { data, error } = useResource('overview/', overviewSchema);
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Dashboard" subtitle="Docker Swarm overview" />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={160} aria-label="Loading dashboard" />}
      {data && (
        <>
          {!data.cluster_ready && <WaggleAlert color="yellow">Swarm status is unavailable.</WaggleAlert>}
          <WaggleSimpleGrid cols={{ base: 1, xs: 3 }}>
            {[
              ['Projects', data.projects],
              ['Services', data.services],
              ['Ready nodes', data.nodes_ready + ' / ' + data.nodes_total],
            ].map(([label, value]) => (
              <WaggleCard key={label} withBorder>
                <WaggleText  size="sm">{label}</WaggleText>
                <WaggleText size="xl" fw={700}>{value}</WaggleText>
              </WaggleCard>
            ))}
          </WaggleSimpleGrid>
          <WaggleSimpleGrid cols={{ base: 1, md: 2 }}>
            <WaggleStack>
              <WaggleTitle order={2} size="h3">Recent deployments</WaggleTitle>
              {data.deployments.length === 0 && <WaggleText >No deployments yet.</WaggleText>}
              {data.deployments.map((job) => (
                <ResourceRow key={job.id} title={job.service}
                  href={'/apps/' + job.service_id + '/deployments/' + job.id + '/'}
                  trailing={<WaggleBadge color={job.state === 'failed' ? 'red' : 'waggleBlue'}>{job.state_label}</WaggleBadge>} />
              ))}
            </WaggleStack>
            <WaggleStack>
              <WaggleTitle order={2} size="h3">Servers</WaggleTitle>
              {data.servers.length === 0 && <WaggleText >No registered servers.</WaggleText>}
              {data.servers.map((server) => (
                <ResourceRow key={server.id} title={server.name} href={'/servers/' + server.id + '/'}
                  trailing={<WaggleBadge color={server.status === 'ready' ? 'green' : 'gray'}>{server.status}</WaggleBadge>} />
              ))}
            </WaggleStack>
          </WaggleSimpleGrid>
        </>
      )}
    </WaggleStack>
  );
}
