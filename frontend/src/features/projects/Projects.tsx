import { FolderKanban, Layers, Plus, SearchX } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { serviceSchema } from '@/lib/api/contracts';
import { useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, LoadingState, MissingState, PageHeader, PartialNotice, SearchField,
  StatusBadge, WaggleButton, WaggleCard, WaggleGroup, WaggleStack, WaggleText,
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
          ? 'Environments group services that share a deployment target and configuration.'
          : 'Group applications and databases by project, then promote them through environments.'}
        actions={bootstrap.staff && (
          <WaggleButton component="a" href={href} leftSection={<Plus size={15} />}>
            {id ? 'New environment' : 'New project'}
          </WaggleButton>
        )}
        meta={data && (
          <span className="wg-page-meta-item">
            {count} {current ? (count === 1 ? 'environment' : 'environments') : (count === 1 ? 'project' : 'projects')}
          </span>
        )}
      />

      {error && !data && (error.status === 404
        ? <MissingState description={errorDescription(error)} />
        : <ErrorState title="Projects unavailable" description={errorDescription(error)} onRetry={reload} />)}
      {error && data && <PartialNotice onRetry={reload}>Some project data may be out of date.</PartialNotice>}
      {loading && <LoadingState label={id ? 'Loading project' : 'Loading projects'} />}

      {data && (
        <>
          <WaggleGroup justify="space-between" align="center" wrap="wrap">
            <SearchField value={query} onChange={setQuery} label={id ? 'Search environments' : 'Search projects'}
              placeholder={id ? 'Filter environments…' : 'Filter projects…'} />
            <span className="wg-count">
              {(current ? visibleEnvironments.length : visibleProjects.length)} of {(current ? current.environments : data).length} shown
              {refreshing ? ' · refreshing' : ''}
            </span>
          </WaggleGroup>

          {(current ? visibleEnvironments.length : visibleProjects.length) === 0 && needle ? (
            <EmptyState
              icon={<SearchX size={21} />}
              title="No matches"
              description={`Nothing matches “${query}”. Clear the filter to see everything.`}
              actions={<WaggleButton variant="default" onClick={() => setQuery('')}>Clear filter</WaggleButton>}
            />
          ) : current ? (
            visibleEnvironments.length === 0 ? (
              <EmptyState
                icon={<Layers size={21} />}
                title="No environments yet"
                description="An environment is a deployment target, such as staging or production."
                actions={bootstrap.staff && (
                  <WaggleButton component="a" href={href}>Create the first environment</WaggleButton>
                )}
              />
            ) : (
              <div className="wg-grid wg-grid-3">
                {visibleEnvironments.map((item) => (
                  <WaggleCard key={item.id}>
                    <div className="wg-card-head">
                      <div>
                        <a className="wg-card-title" href={'/apps/environments/' + item.id + '/'}>{item.name}</a>
                        <p className="wg-card-hint">{item.slug ? '/' + item.slug : 'Deployment environment'}</p>
                      </div>
                      <span className="wg-state-icon" aria-hidden="true"><Layers size={18} /></span>
                    </div>
                    <div className="wg-card-foot">
                      <WaggleButton component="a" href={'/apps/environments/' + item.id + '/'} variant="default" size="xs">
                        Open environment
                      </WaggleButton>
                    </div>
                  </WaggleCard>
                ))}
              </div>
            )
          ) : visibleProjects.length === 0 ? (
            <EmptyState
              icon={<FolderKanban size={21} />}
              title="No projects yet"
              description="Create a project to group environments, services, and databases."
              actions={bootstrap.staff && <WaggleButton component="a" href="/apps/projects/new/">Create a project</WaggleButton>}
            />
          ) : (
            <div className="wg-grid wg-grid-3">
              {visibleProjects.map((item) => (
                <WaggleCard key={item.id}>
                  <div className="wg-card-head">
                    <div>
                      <a className="wg-card-title" href={'/apps/projects/' + item.id + '/'}>{item.name}</a>
                      <p className="wg-card-hint">{item.environments.length} {item.environments.length === 1 ? 'environment' : 'environments'}</p>
                    </div>
                    <span className="wg-state-icon" aria-hidden="true"><FolderKanban size={18} /></span>
                  </div>
                  <div className="wg-card-body">
                    {item.environments.length === 0 ? (
                      <WaggleText size="sm" c="dimmed">No environments yet.</WaggleText>
                    ) : (
                      <WaggleStack gap={4}>
                        {item.environments.map((env) => (
                          <a key={env.id} className="wg-list-title" href={'/apps/environments/' + env.id + '/'}>{env.name}</a>
                        ))}
                      </WaggleStack>
                    )}
                  </div>
                  <div className="wg-card-foot">
                    <WaggleButton component="a" href={'/apps/projects/' + item.id + '/'} variant="default" size="xs">
                      Open project
                    </WaggleButton>
                  </div>
                </WaggleCard>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

export function Environment({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/environments/' + bootstrap.id + '/';
  const { data, error, loading, refreshing, reload } = useResource('environments/' + bootstrap.id + '/', environmentDetail);
  const [query, setQuery] = useUrlFilter('q');
  const needle = query.trim().toLowerCase();
  const services = (data?.services ?? []).filter((service) =>
    !needle || service.slug.toLowerCase().includes(needle) || (service.image || service.repository).toLowerCase().includes(needle));

  return (
    <>
      <PageHeader
        eyebrow={data ? data.project.name : 'Environment'}
        title={data?.name ?? 'Environment'}
        description={data ? `Services running in the ${data.name} environment.` : undefined}
        actions={bootstrap.staff && (
          <WaggleButton component="a" href={base + 'new/'}>Add a resource</WaggleButton>
        )}
        meta={data && (
          <span className="wg-page-meta-item">{data.services.length} {data.services.length === 1 ? 'service' : 'services'}</span>
        )}
      />

      {error && !data && (error.status === 404
        ? <MissingState description={errorDescription(error)} />
        : <ErrorState title="Environment unavailable" description={errorDescription(error)} onRetry={reload} />)}
      {error && data && <PartialNotice onRetry={reload}>Some service data may be out of date.</PartialNotice>}
      {loading && <LoadingState label="Loading environment" />}

      {data && (
        <>
          <WaggleGroup justify="space-between" align="center" wrap="wrap">
            <SearchField value={query} onChange={setQuery} label="Search services" placeholder="Filter services…" />
            <span className="wg-count">{services.length} of {data.services.length} shown{refreshing ? ' · refreshing' : ''}</span>
          </WaggleGroup>

          {data.services.length === 0 ? (
            <EmptyState
              icon={<Layers size={21} />}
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
              icon={<SearchX size={21} />}
              title="No matching services"
              description={`Nothing in this environment matches “${query}”.`}
              actions={<WaggleButton variant="default" onClick={() => setQuery('')}>Clear filter</WaggleButton>}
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
                        <p className="wg-list-detail">Port {service.port}</p>
                      </td>
                      <td><code>{service.image || service.repository || '—'}</code></td>
                      <td>{service.domains.length > 0 ? service.domains.join(', ') : <span className="wg-help">Not routed</span>}</td>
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
