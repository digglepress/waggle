import { Link, useSearchParams } from 'react-router-dom';
import { FolderKanban, Layers, Plus, SearchX } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, LoadingState, MissingState, PageHeader, PartialNotice,
  ResourceRow, SearchField, BumbleCDButton, BumbleCDGroup,
} from '@/ui';

export { Environment } from './Environment';

const environment = z.object({ id: z.number(), name: z.string(), slug: z.string().default('') });
const projects = z.array(environment.extend({ environments: z.array(environment) }));

export function Projects({ bootstrap }: { bootstrap: Bootstrap }) {
  const id = bootstrap.id;
  const [params] = useSearchParams();
  const tag = id ? null : params.get('tag');
  const { data, error, loading, refreshing, reload } = useResource(id ? 'projects/' + id + '/' : 'projects/' + (tag ? '?tag=' + encodeURIComponent(tag) : ''), projects);
  const [query, setQuery] = useUrlFilter('q');
  const current = id ? data?.[0] : undefined;
  const href = id ? '/apps/projects/' + id + '/environments/new/' : '/apps/projects/new/';
  const needle = query.trim().toLowerCase();
  const visibleEnvironments = (current?.environments ?? []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
  const visibleProjects = (!current ? data ?? [] : []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
  const count = current ? current.environments.length : data?.length ?? 0;

  return (
    <div className="wg-projects-page">
      <PageHeader
        eyebrow={current ? 'Project' : 'Workspace'}
        title={current?.name ?? (tag ? 'Projects with services tagged ' + tag : 'Projects')}
        description={current
          ? 'Environments isolate deployment targets and runtime configuration.'
          : 'Group applications and databases by project, then promote across environments.'}
        actions={bootstrap.staff && (
          <BumbleCDButton component={Link} to={href} leftSection={<Plus size={15} strokeWidth={1.75} />}>
            {id ? 'New environment' : 'New project'}
          </BumbleCDButton>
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
              actions={<BumbleCDButton variant="default" onClick={() => setQuery('')}>Clear filter</BumbleCDButton>}
            />
          ) : current ? (
            visibleEnvironments.length === 0 ? (
              <EmptyState
                icon={<Layers size={20} strokeWidth={1.75} />}
                title="No environments yet"
                description="An environment is a deployment target, such as staging or production."
                actions={bootstrap.staff && (
                  <BumbleCDButton component={Link} to={href}>Create the first environment</BumbleCDButton>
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
                      <BumbleCDGroup gap="xs">
                        {bootstrap.staff && (
                          <BumbleCDButton component={Link} to={'/apps/environments/' + item.id + '/new/'} variant="default" size="xs">
                            Add resource
                          </BumbleCDButton>
                        )}
                        <BumbleCDButton component={Link} to={'/apps/environments/' + item.id + '/'} variant="default" size="xs">
                          Open
                        </BumbleCDButton>
                      </BumbleCDGroup>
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
              actions={bootstrap.staff && <BumbleCDButton component={Link} to="/apps/projects/new/">Create a project</BumbleCDButton>}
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
                        <Link to={'/apps/projects/' + item.id + '/'}>{item.name}</Link>
                        {item.slug && <p className="wg-list-detail wg-mono">/{item.slug}</p>}
                      </td>
                      <td>
                        {item.environments.length === 0 ? (
                          <span className="wg-help">No environments</span>
                        ) : (
                          <BumbleCDGroup gap="xs" wrap="wrap">
                            {item.environments.map((env) => (
                              <Link key={env.id} className="wg-badge" to={'/apps/environments/' + env.id + '/'}>
                                {env.name}
                              </Link>
                            ))}
                          </BumbleCDGroup>
                        )}
                      </td>
                      <td className="wg-numeric wg-mono">{item.environments.length}</td>
                      <td className="wg-numeric">
                        <BumbleCDGroup gap="xs" justify="flex-end">
                          {bootstrap.staff && (
                            <BumbleCDButton component={Link} to={'/apps/projects/' + item.id + '/environments/new/'} variant="default" size="xs">
                              + Env
                            </BumbleCDButton>
                          )}
                          <BumbleCDButton component={Link} to={'/apps/projects/' + item.id + '/'} variant="default" size="xs">
                            Open
                          </BumbleCDButton>
                        </BumbleCDGroup>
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
