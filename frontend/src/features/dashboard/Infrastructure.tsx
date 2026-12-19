import { Link } from 'react-router-dom';
import { useState } from 'react';
import { Activity, Boxes, RefreshCw, SearchX, Server as ServerIcon } from 'lucide-react';
import { z } from 'zod';

import { Events, eventsSchema, useRuntimeRefresh } from '@/features/services/Runtime';
import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, FilterChips, LoadingState, PageHeader, PartialNotice, ProgressMeter,
  ReplicaGauge, SearchField, Section, StatusBadge, StatusBand, BumbleCDAlert, BumbleCDButton,
} from '@/ui';

const cluster = z.object({
  events: eventsSchema.optional(),
  ready: z.boolean(),
  nodes: z.array(z.object({
    id: z.string(), hostname: z.string(), role: z.string(), state: z.string(), availability: z.string(),
  })),
  services: z.array(z.object({ name: z.string(), running: z.number(), desired: z.number() })),
});
const servers = z.array(z.object({ id: z.number(), name: z.string(), status: z.string(), is_local: z.boolean() }));

export function Cluster() {
  const { data, error, loading, refreshing, reload } = useResource('cluster/', cluster);
  useRuntimeRefresh(!!data?.events && !refreshing, reload);
  const readyNodes = data?.nodes.filter((node) => node.state === 'ready').length ?? 0;
  const managers = data?.nodes.filter((node) => node.role === 'manager').length ?? 0;
  const workers = data?.nodes.filter((node) => node.role !== 'manager').length ?? 0;
  const healthy = data?.services.filter((service) => service.running === service.desired).length ?? 0;

  return (
    <div className="wg-infrastructure-page">
      <PageHeader
        eyebrow="Infrastructure"
        title="Cluster"
        description="Live Docker Swarm membership and service convergence."
        actions={
          <BumbleCDButton
            variant="default"
            onClick={reload}
            disabled={loading || refreshing}
            leftSection={<RefreshCw size={15} strokeWidth={1.75} />}
          >
            Refresh
          </BumbleCDButton>
        }
        meta={data && (
          <>
            <span className="wg-page-meta-item">
              <StatusBadge state={data.ready ? 'ready' : 'unavailable'} label={data.ready ? 'Swarm reachable' : 'Swarm unavailable'} />
            </span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {error && !data && <ErrorState title="Cluster state unavailable" description={errorDescription(error)} onRetry={reload} />}
      {error && data && <PartialNotice onRetry={reload}>Cluster state may be out of date.</PartialNotice>}
      {loading && <LoadingState label="Loading cluster" />}

      {data && (
        <>
          {!data.ready && (
            <BumbleCDAlert color="yellow" title="Swarm status is unavailable">
              The Docker socket did not report cluster state. Confirm the control plane can reach the Swarm manager.
            </BumbleCDAlert>
          )}

          <StatusBand
            label="Swarm capacity"
            items={[
              {
                label: 'Readiness',
                value: data.ready ? 'Ready' : 'Unavailable',
                hint: 'Control plane socket',
                icon: <Activity size={13} strokeWidth={1.75} />,
                tone: data.ready ? 'success' : 'danger',
              },
              {
                label: 'Nodes ready',
                value: `${readyNodes} / ${data.nodes.length}`,
                hint: `${managers} manager · ${workers} worker`,
                icon: <ServerIcon size={13} strokeWidth={1.75} />,
              },
              {
                label: 'Services',
                value: data.services.length,
                hint: 'Scheduled Swarm services',
                icon: <Boxes size={13} strokeWidth={1.75} />,
              },
              {
                label: 'Converged',
                value: `${healthy} / ${data.services.length}`,
                hint: 'Running matches desired',
                icon: <Boxes size={13} strokeWidth={1.75} />,
              },
            ]}
          />

          <Section title="Nodes" hint="Hosts currently registered in this Swarm.">
            {data.nodes.length === 0 ? (
              <EmptyState
                icon={<ServerIcon size={20} strokeWidth={1.75} />}
                title="No nodes reported"
                description="Add a server and join it to the Swarm to schedule workloads."
              />
            ) : (
              <div className="wg-node-grid">
                {data.nodes.map((node) => (
                  <article className="wg-node-tile" key={node.id}>
                    <div className="wg-node-head">
                      <span className="wg-list-title wg-mono">{node.hostname}</span>
                      <StatusBadge state={node.state} />
                    </div>
                    <div className="wg-node-meta">
                      <span>{node.role.toUpperCase()}</span>
                      <StatusBadge state={node.availability} />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </Section>

          <Section title="Services" hint="Swarm services managed by BumbleCD and the edge proxy.">
            {data.services.length === 0 ? (
              <EmptyState
                icon={<Boxes size={20} strokeWidth={1.75} />}
                title="No Swarm services"
                description="Deploy a service from a project to schedule it on this cluster."
              />
            ) : (
              <div className="wg-table-wrap">
                <table className="wg-table">
                  <thead>
                    <tr>
                      <th scope="col">Service</th>
                      <th scope="col">Replicas</th>
                      <th scope="col">Convergence</th>
                      <th scope="col">State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.services.map((service) => {
                      const healthyNow = service.running === service.desired;
                      return (
                        <tr key={service.name}>
                          <td><code>{service.name}</code></td>
                          <td><ReplicaGauge running={service.running} desired={service.desired} /></td>
                          <td className="wg-service-progress-cell">
                            <ProgressMeter value={service.running} max={service.desired} label={service.name + ' replicas'} />
                          </td>
                          <td>
                            <StatusBadge
                              state={healthyNow ? 'running' : service.running > 0 ? 'converging' : 'failed'}
                              label={healthyNow ? 'Converged' : service.running > 0 ? 'Converging' : 'Stopped'}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
          {data.events && <Events events={data.events} cluster />}
        </>
      )}
    </div>
  );
}

type ServerFilter = 'all' | 'ready' | 'attention';

export function Servers({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, loading, refreshing, reload } = useResource('servers/', servers);
  const [query, setQuery] = useUrlFilter('q');
  const [statusFilter, setStatusFilter] = useState<ServerFilter>('all');
  const needle = query.trim().toLowerCase();

  const readyCount = (data ?? []).filter((s) => s.status === 'ready').length;
  const attentionCount = (data ?? []).filter((s) => s.status !== 'ready').length;

  const visible = (data ?? []).filter((server) => {
    if (needle && !server.name.toLowerCase().includes(needle)) return false;
    if (statusFilter === 'ready' && server.status !== 'ready') return false;
    if (statusFilter === 'attention' && server.status === 'ready') return false;
    return true;
  });

  return (
    <div className="wg-infrastructure-page">
      <PageHeader
        eyebrow="Infrastructure"
        title="Servers"
        description="Hosts registered with BumbleCD. The control plane host is managed automatically."
        actions={bootstrap.staff && <BumbleCDButton component={Link} to="/servers/add/">Add server</BumbleCDButton>}
        meta={data && (
          <>
            <span className="wg-page-meta-item wg-mono">{readyCount}/{data.length} ready</span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {error && !data && <ErrorState title="Servers unavailable" description={errorDescription(error)} onRetry={reload} />}
      {error && data && <PartialNotice onRetry={reload}>Server status may be out of date.</PartialNotice>}
      {loading && <LoadingState label="Loading servers" />}

      {data && (
        <>
          <div className="wg-toolbar">
            <SearchField value={query} onChange={setQuery} label="Search servers" placeholder="Filter servers…" />
            <FilterChips
              label="Server status filter"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: 'All', count: data.length },
                { value: 'ready', label: 'Ready', count: readyCount },
                { value: 'attention', label: 'Attention', count: attentionCount },
              ]}
            />
            <span className="wg-spacer" />
            <span className="wg-count">{visible.length} of {data.length} shown</span>
          </div>

          {data.length === 0 ? (
            <EmptyState
              icon={<ServerIcon size={20} strokeWidth={1.75} />}
              title="No servers registered"
              description="Add a host to give the Swarm more capacity. BumbleCD joins it over SSH and verifies Docker."
              actions={bootstrap.staff && <BumbleCDButton component={Link} to="/servers/add/">Add server</BumbleCDButton>}
            />
          ) : visible.length === 0 ? (
            <EmptyState
              icon={<SearchX size={20} strokeWidth={1.75} />}
              title="No matching servers"
              description="No servers match the active filters."
              actions={
                <BumbleCDButton variant="default" onClick={() => { setQuery(''); setStatusFilter('all'); }}>
                  Clear filter
                </BumbleCDButton>
              }
            />
          ) : (
            <div className="wg-table-wrap">
              <table className="wg-table">
                <thead>
                  <tr>
                    <th scope="col">Server</th>
                    <th scope="col">Role</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="wg-numeric"><span className="wg-visually-hidden">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((server) => (
                    <tr key={server.id}>
                      <td>
                        {bootstrap.staff
                          ? <Link to={'/servers/' + server.id + '/'}>{server.name}</Link>
                          : <span className="wg-list-title">{server.name}</span>}
                      </td>
                      <td>
                        <span className="wg-badge">{server.is_local ? 'Control plane' : 'Swarm node'}</span>
                      </td>
                      <td><StatusBadge state={server.status} /></td>
                      <td className="wg-numeric">
                        {bootstrap.staff && (
                          <BumbleCDButton component={Link} to={'/servers/' + server.id + '/'} variant="default" size="xs">
                            Manage
                          </BumbleCDButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
