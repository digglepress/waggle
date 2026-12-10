import { Boxes, SearchX, Server as ServerIcon } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, LoadingState, Metric, PageHeader, PartialNotice, ProgressMeter,
  SearchField, Section, StatusBadge, WaggleAlert, WaggleButton, WaggleText,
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
  const { data, error, loading, refreshing, reload } = useResource('cluster/', cluster);
  const healthy = data?.services.filter((service) => service.running === service.desired).length ?? 0;
  return (
    <>
      <PageHeader
        eyebrow="Infrastructure"
        title="Cluster"
        description="Live Docker Swarm membership and service convergence."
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
            <WaggleAlert color="yellow" title="Swarm status is unavailable">
              The Docker socket did not report cluster state. Confirm the control plane can reach the Swarm manager.
            </WaggleAlert>
          )}

          <div className="wg-grid wg-grid-3">
            <Metric label="Nodes ready" value={data.nodes.filter((node) => node.state === 'ready').length + ' / ' + data.nodes.length}
              icon={<Boxes size={14} />} hint="Swarm membership" />
            <Metric label="Services" value={data.services.length} icon={<Boxes size={14} />} hint="Desired workloads" />
            <Metric label="Converged" value={healthy + ' / ' + data.services.length} icon={<Boxes size={14} />}
              hint="Running match desired replicas" />
          </div>

          <Section title="Nodes" hint="Every host that is part of this Swarm.">
            {data.nodes.length === 0 ? (
              <EmptyState icon={<ServerIcon size={21} />} title="No nodes reported"
                description="Add a server and join it to the Swarm to schedule workloads." />
            ) : (
              <div className="wg-table-wrap">
                <table className="wg-table">
                  <thead>
                    <tr><th scope="col">Hostname</th><th scope="col">Role</th><th scope="col">State</th><th scope="col">Availability</th></tr>
                  </thead>
                  <tbody>
                    {data.nodes.map((node) => (
                      <tr key={node.id}>
                        <td><span className="wg-list-title">{node.hostname}</span></td>
                        <td>{node.role}</td>
                        <td><StatusBadge state={node.state} /></td>
                        <td>{node.availability}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          <Section title="Services" hint="Swarm services managed by Waggle and the edge proxy.">
            {data.services.length === 0 ? (
              <EmptyState icon={<Boxes size={21} />} title="No Swarm services"
                description="Deploy a service from a project to schedule it on this cluster." />
            ) : (
              <div className="wg-table-wrap">
                <table className="wg-table">
                  <thead>
                    <tr><th scope="col">Service</th><th scope="col">Replicas</th><th scope="col">State</th></tr>
                  </thead>
                  <tbody>
                    {data.services.map((service) => {
                      const healthyNow = service.running === service.desired;
                      return (
                        <tr key={service.name}>
                          <td><code>{service.name}</code></td>
                          <td style={{ minWidth: 180 }}>
                            <WaggleText size="xs" c="dimmed" mb={5}>{service.running} / {service.desired} running</WaggleText>
                            <ProgressMeter value={service.running} max={service.desired} label={service.name + ' replicas'} />
                          </td>
                          <td>
                            <StatusBadge state={healthyNow ? 'running' : service.running > 0 ? 'converging' : 'failed'}
                              label={healthyNow ? 'Converged' : service.running > 0 ? 'Converging' : 'Stopped'} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}

export function Servers({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, loading, refreshing, reload } = useResource('servers/', servers);
  const [query, setQuery] = useUrlFilter('q');
  const needle = query.trim().toLowerCase();
  const visible = (data ?? []).filter((server) => !needle || server.name.toLowerCase().includes(needle));

  return (
    <>
      <PageHeader
        eyebrow="Infrastructure"
        title="Servers"
        description="Hosts registered with Waggle. The control plane host is managed automatically."
        actions={bootstrap.staff && <WaggleButton component="a" href="/servers/add/">Add server</WaggleButton>}
        meta={data && (
          <span className="wg-page-meta-item">{data.filter((server) => server.status === 'ready').length} of {data.length} ready{refreshing ? ' · refreshing' : ''}</span>
        )}
      />

      {error && !data && <ErrorState title="Servers unavailable" description={errorDescription(error)} onRetry={reload} />}
      {error && data && <PartialNotice onRetry={reload}>Server status may be out of date.</PartialNotice>}
      {loading && <LoadingState label="Loading servers" />}

      {data && (
        <>
          <div className="wg-toolbar">
            <SearchField value={query} onChange={setQuery} label="Search servers" placeholder="Filter servers…" />
            <span className="wg-spacer" />
            <span className="wg-count">{visible.length} of {data.length} shown</span>
          </div>

          {data.length === 0 ? (
            <EmptyState
              icon={<ServerIcon size={21} />}
              title="No servers registered"
              description="Add a host to give the Swarm more capacity. Waggle joins it over SSH and verifies Docker."
              actions={bootstrap.staff && <WaggleButton component="a" href="/servers/add/">Add server</WaggleButton>}
            />
          ) : visible.length === 0 ? (
            <EmptyState icon={<SearchX size={21} />} title="No matching servers"
              description={`No server name matches “${query}”.`}
              actions={<WaggleButton variant="default" onClick={() => setQuery('')}>Clear filter</WaggleButton>} />
          ) : (
            <div className="wg-table-wrap">
              <table className="wg-table">
                <thead>
                  <tr><th scope="col">Server</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col"><span className="wg-visually-hidden">Actions</span></th></tr>
                </thead>
                <tbody>
                  {visible.map((server) => (
                    <tr key={server.id}>
                      <td>
                        {bootstrap.staff
                          ? <a href={'/servers/' + server.id + '/'}>{server.name}</a>
                          : <span className="wg-list-title">{server.name}</span>}
                      </td>
                      <td>{server.is_local ? 'Control plane' : 'Swarm node'}</td>
                      <td><StatusBadge state={server.status} /></td>
                      <td>
                        {bootstrap.staff && (
                          <WaggleButton component="a" href={'/servers/' + server.id + '/'} variant="default" size="xs">
                            Manage
                          </WaggleButton>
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
    </>
  );
}
