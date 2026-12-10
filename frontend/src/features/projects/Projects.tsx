import { z } from 'zod';

import type { Bootstrap } from '@/lib/api/contracts';
import { serviceSchema } from '@/lib/api/contracts';
import { useResource } from '@/lib/api/client';
import { PageHeader, ResourceRow, WaggleAlert, WaggleButton, WaggleSkeleton, WaggleStack, WaggleText } from '@/ui';

const environment = z.object({ id: z.number(), name: z.string() });
const projects = z.array(environment.extend({ environments: z.array(environment) }));
const environmentDetail = environment.extend({ project: environment, services: z.array(serviceSchema) });

export function Projects({ bootstrap }: { bootstrap: Bootstrap }) {
  const id = bootstrap.id;
  const { data, error } = useResource(id ? 'projects/' + id + '/' : 'projects/', projects);
  const current = id ? data?.[0] : undefined;
  const href = id ? '/apps/projects/' + id + '/environments/new/' : '/apps/projects/new/';
  return (
    <WaggleStack gap="lg">
      <PageHeader title={current?.name ?? 'Projects'} actions={bootstrap.staff && (
        <WaggleButton component="a" href={href}>{id ? 'New environment' : 'New project'}</WaggleButton>
      )} />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} aria-label="Loading projects" />}
      {data?.length === 0 && <WaggleText >No projects yet.</WaggleText>}
      {current && current.environments.length === 0 && <WaggleText >No environments yet.</WaggleText>}
      {current ? current.environments.map((item) => (
        <ResourceRow key={item.id} title={item.name} href={'/apps/environments/' + item.id + '/'} />
      )) : data?.map((item) => (
        <ResourceRow key={item.id} title={item.name} href={'/apps/projects/' + item.id + '/'}
          detail={item.environments.map((env) => env.name).join(', ')} />
      ))}
    </WaggleStack>
  );
}

export function Environment({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/apps/environments/' + bootstrap.id + '/';
  const { data, error } = useResource('environments/' + bootstrap.id + '/', environmentDetail);
  return (
    <WaggleStack gap="lg">
      <PageHeader title={data?.name ?? 'Environment'} subtitle={data?.project.name} actions={bootstrap.staff && (
        <WaggleButton component="a" href={base + 'new/'}>Add a resource</WaggleButton>
      )} />
      {error && <WaggleAlert color="red">{error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} aria-label="Loading environment" />}
      {data?.services.length === 0 && <WaggleText >No services in this environment.</WaggleText>}
      {data?.services.map((service) => (
        <ResourceRow key={service.id} title={service.slug} href={'/apps/' + service.id + '/'}
          detail={service.image || service.repository} trailing={service.latest_deployment?.state_label} />
      ))}
    </WaggleStack>
  );
}
