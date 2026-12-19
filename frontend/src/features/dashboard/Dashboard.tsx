import { Link } from 'react-router-dom';
import { Activity, Boxes, Database, FolderKanban, Plus, Rocket, Server } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import { deploymentSchema } from '@/lib/api/contracts';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  Checklist, EmptyState, ErrorState, LoadingState, PageHeader, PartialNotice, ResourceRow,
  Section, StatusBadge, StatusBand, TimelineRow, BumbleCDAlert, BumbleCDButton, BumbleCDCard,
} from '@/ui';

const overviewSchema = z.object({
  cluster_ready: z.boolean(),
  projects: z.number(),
  services: z.number(), active_services: z.number(),
  nodes_ready: z.number(),
  nodes_total: z.number(),
  servers: z.array(z.object({ id: z.number(), name: z.string(), status: z.string(), is_local: z.boolean() })),
  deployments: z.array(deploymentSchema.extend({ service_id: z.number(), service: z.string() })),
  recent_projects: z.array(z.object({
    id: z.number(), name: z.string(), slug: z.string(), environment_count: z.number(), updated_at: z.string(),
  })),
  recent_services: z.array(z.object({
    id: z.number(), slug: z.string(), project: z.string(), environment: z.string(), image: z.string(),
    database: z.boolean(), updated_at: z.string(),
  })),
  recent_databases: z.array(z.object({
    id: z.number(), slug: z.string(), project: z.string(), environment: z.string(), engine: z.string(), updated_at: z.string(),
  })),
});

export function Dashboard({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, loading, refreshing, reload } = useResource('overview/', overviewSchema);

  return (
    <div className="wg-dashboard">
      <PageHeader
        eyebrow="Control plane"
        title="Dashboard"
        description="Deploy, observe, and maintain your services from one workspace."
        actions={bootstrap.staff && (
          <>
            <BumbleCDButton component={Link} to="/servers/add/" variant="default" leftSection={<Server size={15} strokeWidth={1.75} />}>
              Add server
            </BumbleCDButton>
            <BumbleCDButton component={Link} to="/apps/projects/new/" leftSection={<Plus size={15} strokeWidth={1.75} />}>
              New project
            </BumbleCDButton>
          </>
        )}
        meta={data && (
          <>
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
            <BumbleCDAlert color="yellow" title="Swarm status is unavailable">
              The control plane is running, but it cannot read cluster state. Node and service counts may be stale.
            </BumbleCDAlert>
          )}

          <section className="wg-dashboard-hero" aria-label="Cluster overview">
            <div className="wg-dashboard-hero-copy">
              <span className="wg-dashboard-kicker">Workspace overview</span>
              <h2>Your cluster at a glance</h2>
              <p>Keep applications, infrastructure, and rollout activity in one focused control plane.</p>
            </div>
            <div className="wg-dashboard-hero-status">
              <StatusBadge
                state={data.cluster_ready ? 'ready' : 'unavailable'}
                label={data.cluster_ready ? 'Swarm ready' : 'Swarm unavailable'}
              />
              <span className="wg-dashboard-hero-count wg-mono">{data.nodes_ready}/{data.nodes_total} nodes ready</span>
            </div>
          </section>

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
                hint: data.cluster_ready ? data.active_services + ' running in Swarm' : 'Applications and databases',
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

          <div className="wg-grid wg-grid-3 wg-dashboard-recent-grid">
            <div className="wg-dashboard-recent-projects">
              <Section
              title="Recent projects"
              hint="Projects updated most recently."
              actions={<BumbleCDButton component={Link} to="/apps/" variant="default" size="xs">All projects</BumbleCDButton>}
              >
              {data.recent_projects.length === 0 ? (
                <EmptyState icon={<FolderKanban size={20} strokeWidth={1.75} />} title="No projects yet" description="Create a project to group environments and workloads." />
              ) : (
                <div className="wg-rows-panel">
                  {data.recent_projects.map((project) => (
                    <ResourceRow
                      key={project.id}
                      title={project.name}
                      href={'/apps/projects/' + project.id + '/'}
                      detail={`${project.environment_count} ${project.environment_count === 1 ? 'environment' : 'environments'}`}
                      meta={<span className="wg-mono">/{project.slug}</span>}
                    />
                  ))}
                </div>
              )}
              </Section>
            </div>

            <div className="wg-dashboard-recent-services">
              <Section
              title="Recent services"
              hint="Applications and databases updated most recently."
              actions={<BumbleCDButton component={Link} to="/apps/" variant="default" size="xs">All services</BumbleCDButton>}
              >
              {data.recent_services.length === 0 ? (
                <EmptyState icon={<Rocket size={20} strokeWidth={1.75} />} title="No services yet" description="Deploy an application or database to see it here." />
              ) : (
                <div className="wg-rows-panel">
                  {data.recent_services.map((service) => (
                    <ResourceRow
                      key={service.id}
                      title={service.slug}
                      href={'/apps/' + service.id + '/'}
                      detail={`${service.project} · ${service.environment}`}
                      trailing={<StatusBadge state={service.database ? 'database' : 'service'} label={service.database ? 'Database' : 'Service'} />}
                    />
                  ))}
                </div>
              )}
              </Section>
            </div>

            <div className="wg-dashboard-recent-databases">
              <Section
              title="Recent databases"
              hint="Database resources ready to inspect."
              actions={<BumbleCDButton component={Link} to="/apps/" variant="default" size="xs">All databases</BumbleCDButton>}
              >
              {data.recent_databases.length === 0 ? (
                <EmptyState icon={<Database size={20} strokeWidth={1.75} />} title="No databases yet" description="Database resources will appear here after creation." />
              ) : (
                <div className="wg-rows-panel">
                  {data.recent_databases.map((database) => (
                    <ResourceRow
                      key={database.id}
                      title={database.slug}
                      href={'/apps/' + database.id + '/'}
                      detail={`${database.engine} · ${database.project} / ${database.environment}`}
                      monoTitle
                    />
                  ))}
                </div>
              )}
              </Section>
            </div>
          </div>

          <div className="wg-sidebar-grid wg-dashboard-grid">
            <Section
              title="Rollout stream"
              hint="Chronological deployment activity across all projects."
              actions={<BumbleCDButton component={Link} to="/apps/" variant="default" size="xs">View projects</BumbleCDButton>}
            >
              {data.deployments.length === 0 ? (
                <BumbleCDCard>
                  <EmptyState
                    icon={<Rocket size={20} strokeWidth={1.75} />}
                    title="No deployments yet"
                    description="Follow the steps below to ship your first workload on Swarm."
                    actions={bootstrap.staff && <BumbleCDButton component={Link} to="/apps/">Open projects</BumbleCDButton>}
                  />
                  <Checklist
                    items={[
                      { label: 'Register or verify a Swarm node', done: data.nodes_total > 0 },
                      { label: 'Create a project and environment', done: data.projects > 0 },
                      { label: 'Deploy an application or database service', done: data.services > 0 },
                    ]}
                  />
                </BumbleCDCard>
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
              actions={<BumbleCDButton component={Link} to="/servers/" variant="default" size="xs">All servers</BumbleCDButton>}
            >
              {data.servers.length === 0 ? (
                <EmptyState
                  icon={<Server size={20} strokeWidth={1.75} />}
                  title="No servers registered"
                  description="Add a host over SSH to give the Swarm capacity for workloads."
                  actions={bootstrap.staff && <BumbleCDButton component={Link} to="/servers/add/">Add server</BumbleCDButton>}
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
    </div>
  );
}
