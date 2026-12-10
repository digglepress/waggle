import { Boxes, FolderKanban, Plus, Rocket, Server } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  EmptyState, ErrorState, LoadingState, Metric, PageHeader, PartialNotice, ResourceRow,
  Section, StatusBadge, WaggleAlert, WaggleButton,
} from '@/ui';

const overviewSchema = z.object({
  cluster_ready: z.boolean(),
  projects: z.number(),
  services: z.number(),
  nodes_ready: z.number(),
  nodes_total: z.number(),
  servers: z.array(z.object({ id: z.number(), name: z.string(), status: z.string(), is_local: z.boolean() })),
  deployments: z.array(deploymentSchema.extend({ service_id: z.number(), service: z.string() })),
});

export function Dashboard({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, loading, refreshing, reload } = useResource('overview/', overviewSchema);
  return (
    <>
      <PageHeader
        eyebrow="Control plane"
        title="Dashboard"
        description="The health of your Swarm, the services it runs, and the work that changed it most recently."
        actions={bootstrap.staff && (
          <>
            <WaggleButton component="a" href="/servers/add/" variant="default" leftSection={<Server size={15} />}>
              Add server
            </WaggleButton>
            <WaggleButton component="a" href="/apps/projects/new/" leftSection={<Plus size={15} />}>
              New project
            </WaggleButton>
          </>
        )}
        meta={data && (
          <>
            <span className="wg-page-meta-item">
              <StatusBadge state={data.cluster_ready ? 'ready' : 'unavailable'}
                label={data.cluster_ready ? 'Swarm ready' : 'Swarm unavailable'} />
            </span>
            <span className="wg-page-meta-item">{data.nodes_ready} of {data.nodes_total} nodes ready</span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {error && !data && <ErrorState title="Dashboard unavailable" description={errorDescription(error)} onRetry={reload} />}
      {error && data && <PartialNotice onRetry={reload}>Some dashboard data could not be refreshed.</PartialNotice>}
      {loading && <LoadingState label="Loading dashboard" rows={4} />}

      {data && (
        <>
          {!data.cluster_ready && (
            <WaggleAlert color="yellow" title="Swarm status is unavailable">
              The control plane is running, but it cannot read cluster state. Node and service counts may be stale.
            </WaggleAlert>
          )}

          <div className="wg-grid wg-grid-4">
            <Metric label="Projects" value={data.projects} icon={<FolderKanban size={14} />}
              hint={data.projects === 1 ? 'One project' : 'Grouped environments'} />
            <Metric label="Services" value={data.services} icon={<Rocket size={14} />}
              hint="Applications and databases" />
            <Metric label="Ready nodes" value={`${data.nodes_ready} / ${data.nodes_total}`} icon={<Boxes size={14} />}
              hint={data.nodes_total === 0 ? 'No nodes registered' : data.nodes_ready === data.nodes_total ? 'Every node is ready' : 'A node needs attention'} />
            <Metric label="Recent deployments" value={data.deployments.length} icon={<Rocket size={14} />}
              hint="Latest deployment attempts" />
          </div>

          <div className="wg-sidebar-grid">
            <Section
              title="Recent deployments"
              hint="The last rollout attempts across every environment."
              actions={<WaggleButton component="a" href="/apps/" variant="default" size="xs">View projects</WaggleButton>}
            >
              {data.deployments.length === 0 ? (
                <EmptyState
                  icon={<Rocket size={21} />}
                  title="No deployments yet"
                  description="Deploy a service from a project to see rollout history here."
                  actions={bootstrap.staff && <WaggleButton component="a" href="/apps/">Open projects</WaggleButton>}
                />
              ) : (
                <div className="wg-card">
                  {data.deployments.map((job) => (
                    <ResourceRow
                      key={job.id}
                      title={job.service}
                      href={'/apps/' + job.service_id + '/deployments/' + job.id + '/'}
                      detail={'Deployment #' + job.id}
                      trailing={<StatusBadge state={job.state} label={job.state_label} />}
                    />
                  ))}
                </div>
              )}
            </Section>

            <Section
              title="Servers"
              hint="Hosts registered with this control plane."
              actions={<WaggleButton component="a" href="/servers/" variant="default" size="xs">All servers</WaggleButton>}
            >
              {data.servers.length === 0 ? (
                <EmptyState
                  icon={<Server size={21} />}
                  title="No servers registered"
                  description="Add a host to give Waggle somewhere to run workloads."
                  actions={bootstrap.staff && <WaggleButton component="a" href="/servers/add/">Add server</WaggleButton>}
                />
              ) : (
                <div className="wg-card">
                  {data.servers.map((server) => (
                    <ResourceRow
                      key={server.id}
                      title={server.name}
                      href={'/servers/' + server.id + '/'}
                      detail={server.is_local ? 'Control plane host' : 'Swarm node'}
                      trailing={<StatusBadge state={server.status} />}
                    />
                  ))}
                </div>
              )}
            </Section>
          </div>
        </>
      )}
    </>
  );
}
