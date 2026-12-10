import { Database, GitBranch, Package } from 'lucide-react';
import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, ResourceRow, WaggleAlert, WaggleGroup, WaggleSimpleGrid,
  WaggleSkeleton, WaggleStack, WaggleText, WaggleTitle,
} from '@/ui';

const catalogSchema = z.object({
  name: z.string(), project: z.string(),
  engines: z.array(z.object({ key: z.string(), name: z.string(), description: z.string() })),
});

export function Catalog({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/environments/' + bootstrap.id + '/new/';
  const { data, error } = useResource('environments/' + bootstrap.id + '/catalog/', catalogSchema);
  return (
    <WaggleStack gap="lg">
      <PageHeader title="Add a Resource" subtitle={data && data.project + ' / ' + data.name} />
      <WaggleSimpleGrid cols={{ base: 1, sm: 2 }}>
        <ResourceRow title="Git repository" detail="Build from a Dockerfile in your repository." href={base + 'git/'}
          trailing={<GitBranch aria-hidden size={19} />} />
        <ResourceRow title="Docker image" detail="Deploy an image from a container registry." href={base + 'registry/'}
          trailing={<Package aria-hidden size={19} />} />
      </WaggleSimpleGrid>
      <WaggleTitle order={2} size="h3">Databases</WaggleTitle>
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} aria-label="Loading database templates" />}
      {data?.engines.map((engine) => (
        <ResourceRow key={engine.key} title={engine.name} detail={engine.description}
          href={base + 'databases/' + engine.key + '/'} trailing={<Database aria-hidden size={19} />} />
      ))}
      <WaggleGroup>
        <Database aria-hidden size={19} />
        <WaggleText size="sm">SQLite runs inside your application. Mount a persistent volume for its database file.</WaggleText>
      </WaggleGroup>
    </WaggleStack>
  );
}
