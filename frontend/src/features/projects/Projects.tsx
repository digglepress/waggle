import { useState } from 'react';
import { ExternalLink, FolderKanban, GitBranch, Layers, Package, Plus, SearchX } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { serviceSchema } from '@/lib/api/contracts';
import { useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, FilterChips, LoadingState, MissingState, PageHeader, PartialNotice,
  ResourceRow, SearchField, StatusBadge, WaggleButton, WaggleGroup,
} from '@/ui';

const environment = z.object({ id: z.number(), name: z.string(), slug: z.string().default('') });
const projects = z.array(environment.extend({ environments: z.array(environment) }));
const environmentDetail = environment.extend({ project: environment, services: z.array(serviceSchema) });

export function Projects({ bootstrap }: { bootstrap: Bootstrap }) {
  const id = bootstrap.id;
  const { data, error, loading, refreshing, reload } = useResource(id ? 'projects/' + id + '/' : 'projects/', projects);
  const [query, setQuery] = useUrlFilter('q');
  const current = id ? data?.[0] : undefined;
  const href = id ? '/apps/projects/' + id + '/environments/new/' : '/apps/projects/new/';
  const needle = query.trim().toLowerCase();
  const visibleEnvironments = (current?.environments ?? []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
  const visibleProjects = (!current ? data ?? [] : []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
  const count = current ? current.environments.length : data?.length ?? 0;

  return (
    <>
      <PageHeader
        eyebrow={current ? 'Project' : 'Workspace'}
        title={current?.name ?? 'Projects'}
        description={current
          ? 'Environments isolate deployment targets and runtime configuration.'
          : 'Group applications and databases by project, then promote across environments.'}
        actions={bootstrap.staff && (
          <WaggleButton component="a" href={href} leftSection={<Plus size={15} strokeWidth={1.75} />}>
            {id ? 'New environment' : 'New project'}
          </WaggleButton>
        )}
        meta={data && (
          <>
            <span className="wg-page-meta-item wg-mono">
              {count} {current ? (count === 1 ? 'environment' : 'environments') : (count === 1 ? 'project' : 'projects')}
            </span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {error && !data && (error.status === 404
        ? <MissingState description={errorDescription(error)} />
        : <ErrorState title="Projects unavailable" description={errorDescription(error)} onRetry={reload} />)}
      {error && data && <PartialNotice onRetry={reload}>Some project data may be out of date.</PartialNotice>}
      {loading && <LoadingState label={id ? 'Loading project' : 'Loading projects'} />}

      {data && (
        <>
          <div className="wg-toolbar">
            <SearchField
              value={query}
              onChange={setQuery}
              label={id ? 'Search environments' : 'Search projects'}
              placeholder={id ? 'Filter environments…' : 'Filter projects…'}
            />
            <span className="wg-spacer" />
            <span className="wg-count">
              {(current ? visibleEnvironments.length : visibleProjects.length)} of {(current ? current.environments : data).length} shown
            </span>
          </div>

          {(current ? visibleEnvironments.length : visibleProjects.length) === 0 && needle ? (
            <EmptyState
              icon={<SearchX size={20} strokeWidth={1.75} />}
              title="No matches"
              description={`Nothing matches “${query}”. Clear the filter to see everything.`}
              actions={<WaggleButton variant="default" onClick={() => setQuery('')}>Clear filter</WaggleButton>}
            />
          ) : current ? (
            visibleEnvironments.length === 0 ? (
              <EmptyState
                icon={<Layers size={20} strokeWidth={1.75} />}
                title="No environments yet"
                description="An environment is a deployment target, such as staging or production."
                actions={bootstrap.staff && (
                  <WaggleButton component="a" href={href}>Create the first environment</WaggleButton>
                )}
              />
            ) : (
              <div className="wg-rows-panel">
                {visibleEnvironments.map((item) => (
                  <ResourceRow
                    key={item.id}
                    title={item.name}
                    href={'/apps/environments/' + item.id + '/'}
                    detail={item.slug ? '/' + item.slug : 'Deployment environment'}
                    trailing={
                      <WaggleGroup gap="xs">
                        {bootstrap.staff && (
                          <WaggleButton component="a" href={'/apps/environments/' + item.id + '/new/'} variant="default" size="xs">
                            Add resource
                          </WaggleButton>
                        )}
                        <WaggleButton component="a" href={'/apps/environments/' + item.id + '/'} variant="default" size="xs">
                          Open
                        </WaggleButton>
                      </WaggleGroup>
                    }
                  />
                ))}
              </div>
            )
          ) : visibleProjects.length === 0 ? (
            <EmptyState
              icon={<FolderKanban size={20} strokeWidth={1.75} />}
              title="No projects yet"
              description="Create a project to group environments, services, and databases."
              actions={bootstrap.staff && <WaggleButton component="a" href="/apps/projects/new/">Create a project</WaggleButton>}
            />
          ) : (
            <div className="wg-table-wrap">
              <table className="wg-table">
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Environments</th>
                    <th scope="col" className="wg-numeric">Count</th>
                    <th scope="col" className="wg-numeric"><span className="wg-visually-hidden">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleProjects.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <a href={'/apps/projects/' + item.id + '/'}>{item.name}</a>
                        {item.slug && <p className="wg-list-detail wg-mono">/{item.slug}</p>}
                      </td>
                      <td>
                        {item.environments.length === 0 ? (
                          <span className="wg-help">No environments</span>
                        ) : (
                          <WaggleGroup gap="xs" wrap="wrap">
                            {item.environments.map((env) => (
                              <a key={env.id} className="wg-badge" href={'/apps/environments/' + env.id + '/'}>
                                {env.name}
                              </a>
                            ))}
                          </WaggleGroup>
                        )}
                      </td>
                      <td className="wg-numeric wg-mono">{item.environments.length}</td>
                      <td className="wg-numeric">
                        <WaggleGroup gap="xs" justify="flex-end">
                          {bootstrap.staff && (
                            <WaggleButton component="a" href={'/apps/projects/' + item.id + '/environments/new/'} variant="default" size="xs">
                              + Env
                            </WaggleButton>
                          )}
                          <WaggleButton component="a" href={'/apps/projects/' + item.id + '/'} variant="default" size="xs">
                            Open
                          </WaggleButton>
                        </WaggleGroup>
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

type EnvFilter = 'all' | 'deployed' | 'undeployed';

export function Environment({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/environments/' + bootstrap.id + '/';
  const { data, error, loading, refreshing, reload } = useResource('environments/' + bootstrap.id + '/', environmentDetail);
  const [query, setQuery] = useUrlFilter('q');
  const [stateFilter, setStateFilter] = useState<EnvFilter>('all');
  const needle = query.trim().toLowerCase();
  const scheme = bootstrap.route_tls ? 'https' : 'http';

  const deployedCount = (data?.services ?? []).filter((s) => !!s.latest_deployment).length;
  const undeployedCount = (data?.services ?? []).filter((s) => !s.latest_deployment).length;

  const services = (data?.services ?? []).filter((service) => {
    if (needle && !service.slug.toLowerCase().includes(needle)
      && !(service.image || service.repository).toLowerCase().includes(needle)) {
      return false;
    }
    if (stateFilter === 'deployed' && !service.latest_deployment) return false;
    if (stateFilter === 'undeployed' && service.latest_deployment) return false;
    return true;
  });

  return (
    <>
      <PageHeader
        eyebrow={data ? data.project.name : 'Environment'}
        title={data?.name ?? 'Environment'}
        description={data ? `Services and databases running in ${data.name}.` : undefined}
        actions={bootstrap.staff && (
          <WaggleButton component="a" href={base + 'new/'} leftSection={<Plus size={15} strokeWidth={1.75} />}>
            Add a resource
          </WaggleButton>
        )}
        meta={data && (
          <>
            <span className="wg-page-meta-item wg-mono">{data.services.length} {data.services.length === 1 ? 'resource' : 'resources'}</span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {error && !data && (error.status === 404
        ? <MissingState description={errorDescription(error)} />
        : <ErrorState title="Environment unavailable" description={errorDescription(error)} onRetry={reload} />)}
      {error && data && <PartialNotice onRetry={reload}>Some service data may be out of date.</PartialNotice>}
      {loading && <LoadingState label="Loading environment" />}

      {data && (
        <>
          <div className="wg-toolbar">
            <SearchField value={query} onChange={setQuery} label="Search services" placeholder="Filter services…" />
            <FilterChips
              label="Deployment status filter"
              value={stateFilter}
              onChange={setStateFilter}
              options={[
                { value: 'all', label: 'All', count: data.services.length },
                { value: 'deployed', label: 'Deployed', count: deployedCount },
                { value: 'undeployed', label: 'Not deployed', count: undeployedCount },
              ]}
            />
            <span className="wg-spacer" />
            <span className="wg-count">{services.length} of {data.services.length} shown</span>
          </div>

          {data.services.length === 0 ? (
            <EmptyState
              icon={<Layers size={20} strokeWidth={1.75} />}
              title="This environment is empty"
              description="Add a Git repository, a container image, or a managed database to start deploying."
              actions={bootstrap.staff && (
                <>
                  <WaggleButton component="a" href={base + 'new/'}>Add a resource</WaggleButton>
                  <WaggleButton component="a" href={base + 'new/git/'} variant="default">Deploy from Git</WaggleButton>
                </>
              )}
            />
          ) : services.length === 0 ? (
            <EmptyState
              icon={<SearchX size={20} strokeWidth={1.75} />}
              title="No matching services"
              description="No resources match the active filters."
              actions={
                <WaggleButton variant="default" onClick={() => { setQuery(''); setStateFilter('all'); }}>
                  Clear filter
                </WaggleButton>
              }
            />
          ) : (
            <div className="wg-table-wrap">
              <table className="wg-table">
                <thead>
                  <tr>
                    <th scope="col">Service</th>
                    <th scope="col">Source</th>
                    <th scope="col">Domains</th>
                    <th scope="col">Latest deployment</th>
                  </tr>
                </thead>
                <tbody>
                  {services.map((service) => (
                    <tr key={service.id}>
                      <td>
                        <a href={'/apps/' + service.id + '/'}>{service.slug}</a>
                        <p className="wg-list-detail wg-mono">:{service.port}</p>
                      </td>
                      <td>
                        <span className="wg-page-meta-item">
                          {service.repository
                            ? <GitBranch size={13} strokeWidth={1.75} aria-hidden="true" />
                            : <Package size={13} strokeWidth={1.75} aria-hidden="true" />}
                          <code>{service.image || service.repository || '—'}</code>
                        </span>
                      </td>
                      <td>
                        {service.domains.length > 0 ? (
                          <div className="wg-domain-list">
                            {service.domains.map((domain) => (
                              <span className="wg-domain" key={domain}>
                                <span>{domain}</span>
                                <a href={scheme + '://' + domain} target="_blank" rel="noreferrer" aria-label={`Open ${domain}`}>
                                  <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
                                </a>
                              </span>
                            ))}
                          </div>
                        ) : <span className="wg-help">Not routed</span>}
                      </td>
                      <td>
                        {service.latest_deployment
                          ? <StatusBadge state={service.latest_deployment.state} label={service.latest_deployment.state_label} />
                          : <span className="wg-help">Not deployed</span>}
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
