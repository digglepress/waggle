import type { ReactNode } from 'react';
import { Database, GitBranch, Package } from 'lucide-react';
import { z } from 'zod';

import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  EmptyState, ErrorState, LoadingState, PageHeader, Section, WaggleCard, WaggleText,
} from '@/ui';

const catalogSchema = z.object({
  name: z.string(), project: z.string(),
  engines: z.array(z.object({ key: z.string(), name: z.string(), description: z.string() })),
});

function ResourceCard({ title, description, href, icon }: {
  title: string;
  description: string;
  href: string;
  icon: ReactNode;
}) {
  return (
    <WaggleCard>
      <div className="wg-card-head">
        <div>
          <a className="wg-card-title" href={href}>{title}</a>
          <p className="wg-card-hint">{description}</p>
        </div>
        <span className="wg-state-icon" aria-hidden="true">{icon}</span>
      </div>
    </WaggleCard>
  );
}

export function Catalog({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/environments/' + bootstrap.id + '/new/';
  const { data, error, loading, reload } = useResource('environments/' + bootstrap.id + '/catalog/', catalogSchema);
  return (
    <>
      <PageHeader
        eyebrow={data ? data.project + ' / ' + data.name : 'Environment'}
        title="Add a resource"
        description="Choose how this service gets its build, or create a managed database alongside it."
      />

      {error && !data && <ErrorState title="Resource catalog unavailable" description={errorDescription(error)} onRetry={reload} />}
      {loading && <LoadingState label="Loading resource choices" rows={2} />}

      {data && (
        <>
          <Section title="Application sources" hint="Build and deploy a service from source control or a registry image.">
            <div className="wg-grid wg-grid-2">
              <ResourceCard
                title="Git repository"
                description="Build from a Dockerfile in your repository, with branches and build logs."
                href={base + 'git/'}
                icon={<GitBranch size={19} />}
              />
              <ResourceCard
                title="Docker image"
                description="Run a published image from Docker Hub or a private registry connection."
                href={base + 'registry/'}
                icon={<Package size={19} />}
              />
            </div>
          </Section>

          <Section title="Databases" hint="Create a managed database and connect it to this environment.">
            {data.engines.length === 0 ? (
              <EmptyState icon={<Database size={21} />} title="No database templates"
                description="This build of Waggle does not include managed database templates." />
            ) : (
              <div className="wg-grid wg-grid-2">
                {data.engines.map((engine) => (
                  <ResourceCard
                    key={engine.key}
                    title={engine.name}
                    description={engine.description}
                    href={base + 'databases/' + engine.key + '/'}
                    icon={<Database size={19} />}
                  />
                ))}
              </div>
            )}
          </Section>

          <WaggleText size="xs" c="dimmed">
            SQLite runs inside your application. Mount a persistent volume for its database file.
          </WaggleText>
        </>
      )}
    </>
  );
}
