import { Activity, Boxes, FolderKanban, Plus, Rocket, Server } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  Checklist, EmptyState, ErrorState, LoadingState, PageHeader, PartialNotice, ResourceRow,
  Section, StatusBadge, StatusBand, TimelineRow, WaggleAlert, WaggleButton, WaggleCard,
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
        description="Cluster readiness, host inventory, and recent rollout activity."
        actions={bootstrap.staff && (
          <>
            <WaggleButton component="a" href="/servers/add/" variant="default" leftSection={<Server size={15} strokeWidth={1.75} />}>
              Add server
            </WaggleButton>
            <WaggleButton component="a" href="/apps/projects/new/" leftSection={<Plus size={15} strokeWidth={1.75} />}>
              New project
            </WaggleButton>
          </>
        )}
        meta={data && (
          <>
            <span className="wg-page-meta-item">
              <StatusBadge
                state={data.cluster_ready ? 'ready' : 'unavailable'}
                label={data.cluster_ready ? 'Swarm ready' : 'Swarm unavailable'}
              />
            </span>
            <span className="wg-page-meta-item wg-mono">{data.nodes_ready}/{data.nodes_total} nodes ready</span>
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

          <StatusBand
            label="Cluster summary"
            items={[
              {
                label: 'Cluster',
                value: data.cluster_ready ? 'Ready' : 'Unavailable',
                hint: data.cluster_ready ? 'Docker Swarm reachable' : 'Socket unreachable',
                icon: <Activity size={13} strokeWidth={1.75} />,
                tone: data.cluster_ready ? 'success' : 'danger',
              },
              {
                label: 'Nodes ready',
                value: `${data.nodes_ready} / ${data.nodes_total}`,
                hint: data.nodes_total === 0 ? 'No nodes registered' : data.nodes_ready === data.nodes_total ? 'All nodes healthy' : 'Node needs attention',
                icon: <Boxes size={13} strokeWidth={1.75} />,
              },
              {
                label: 'Services',
                value: data.services,
                hint: 'Applications and databases',
                icon: <Rocket size={13} strokeWidth={1.75} />,
              },
              {
                label: 'Projects',
                value: data.projects,
                hint: data.projects === 1 ? '1 project' : 'Grouped environments',
                icon: <FolderKanban size={13} strokeWidth={1.75} />,
              },
            ]}
          />

          <div className="wg-sidebar-grid">
            <Section
              title="Rollout stream"
              hint="Chronological deployment activity across all projects."
              actions={<WaggleButton component="a" href="/apps/" variant="default" size="xs">View projects</WaggleButton>}
            >
              {data.deployments.length === 0 ? (
                <WaggleCard>
                  <EmptyState
                    icon={<Rocket size={20} strokeWidth={1.75} />}
                    title="No deployments yet"
                    description="Follow the steps below to ship your first workload on Swarm."
                    actions={bootstrap.staff && <WaggleButton component="a" href="/apps/">Open projects</WaggleButton>}
                  />
                  <Checklist
                    items={[
                      { label: 'Register or verify a Swarm node', done: data.nodes_total > 0 },
                      { label: 'Create a project and environment', done: data.projects > 0 },
                      { label: 'Deploy an application or database service', done: data.services > 0 },
                    ]}
                  />
                </WaggleCard>
              ) : (
                <ul className="wg-timeline" aria-label="Recent deployments">
                  {data.deployments.map((job) => (
                    <TimelineRow
                      key={job.id}
                      title={job.service}
                      href={'/apps/' + job.service_id + '/deployments/' + job.id + '/'}
                      detail={'deployment #' + job.id}
                      state={job.state}
                      badge={<StatusBadge state={job.state} label={job.state_label} />}
                    />
                  ))}
                </ul>
              )}
            </Section>

            <Section
              title="Servers"
              hint="Hosts registered with this control plane."
              actions={<WaggleButton component="a" href="/servers/" variant="default" size="xs">All servers</WaggleButton>}
            >
              {data.servers.length === 0 ? (
                <EmptyState
                  icon={<Server size={20} strokeWidth={1.75} />}
                  title="No servers registered"
                  description="Add a host over SSH to give the Swarm capacity for workloads."
                  actions={bootstrap.staff && <WaggleButton component="a" href="/servers/add/">Add server</WaggleButton>}
                />
              ) : (
                <div className="wg-rows-panel">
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
