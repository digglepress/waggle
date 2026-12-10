import { Database, GitBranch, Package } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  EmptyState, ErrorState, LoadingState, PageHeader, ResourceRow, Section, WaggleText,
} from '@/ui';

const catalogSchema = z.object({
  name: z.string(),
  project: z.string(),
  engines: z.array(z.object({ key: z.string(), name: z.string(), description: z.string() })),
});

export function Catalog({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/environments/' + bootstrap.id + '/new/';
  const { data, error, loading, reload } = useResource('environments/' + bootstrap.id + '/catalog/', catalogSchema);

  return (
    <>
      <PageHeader
        eyebrow={data ? data.project + ' / ' + data.name : 'Environment'}
        title="Add a resource"
        description="Choose a build source for an application service or provision a managed database."
      />

      {error && !data && <ErrorState title="Resource catalog unavailable" description={errorDescription(error)} onRetry={reload} />}
      {loading && <LoadingState label="Loading resource choices" rows={2} />}

      {data && (
        <>
          <Section title="Application sources" hint="Deploy a service from source control or a container registry.">
            <div className="wg-rows-panel">
              <ResourceRow
                title="Git repository"
                href={base + 'git/'}
                detail="Build from a Dockerfile in a connected repository, with branches and build logs."
                trailing={
                  <span className="wg-badge" data-tone="brand">
                    <GitBranch size={12} strokeWidth={1.75} aria-hidden="true" />
                    Dockerfile build
                  </span>
                }
              />
              <ResourceRow
                title="Docker image"
                href={base + 'registry/'}
                detail="Run a published image from Docker Hub or a configured private registry."
                trailing={
                  <span className="wg-badge">
                    <Package size={12} strokeWidth={1.75} aria-hidden="true" />
                    Registry pull
                  </span>
                }
              />
            </div>
          </Section>

          <Section title="Databases" hint="Provision a private managed database inside this environment.">
            {data.engines.length === 0 ? (
              <EmptyState
                icon={<Database size={20} strokeWidth={1.75} />}
                title="No database templates"
                description="This build of Waggle does not include managed database templates."
              />
            ) : (
              <div className="wg-rows-panel">
                {data.engines.map((engine) => (
                  <ResourceRow
                    key={engine.key}
                    title={engine.name}
                    href={base + 'databases/' + engine.key + '/'}
                    detail={engine.description}
                    trailing={
                      <span className="wg-badge">
                        <Database size={12} strokeWidth={1.75} aria-hidden="true" />
                        Private Swarm DNS
                      </span>
                    }
                  />
                ))}
              </div>
            )}
          </Section>

          <WaggleText size="xs" c="dimmed">
            SQLite runs inside your application container. Mount a persistent volume for its database file.
          </WaggleText>
        </>
      )}
    </>
  );
}
