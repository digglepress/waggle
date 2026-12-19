import { lazy, type ComponentType } from 'react';
import {
  createBrowserRouter, isRouteErrorResponse, Link, redirectDocument, useRouteLoaderData,
  useRouteError, type LoaderFunctionArgs, type RouteObject,
} from 'react-router-dom';

import { Catalog } from '@/features/projects/Catalog';
import { NameForm } from '@/features/projects/NameForm';
import { Cluster, Servers } from '@/features/dashboard/Infrastructure';
import { Dashboard } from '@/features/dashboard/Dashboard';
import { Environment, Projects } from '@/features/projects/Projects';
import { Deployment } from '@/features/services/Deployment';
import { Account } from '@/features/auth/Account';
import { SignIn } from '@/features/auth/SignIn';
import { Service } from '@/features/services/Service';
import { Setup } from '@/features/auth/Setup';
import { bootstrapSchema, type Bootstrap } from '@/lib/api/contracts';
import { integrationsPath } from '@/lib/routes';
import { useUiStore } from '@/stores/ui';
import { App, Workspace } from './App';

const Operations = lazy(() => import('@/features/operations/Operations'));
const Monitoring = lazy(() => import('@/features/monitoring/Monitoring'));
const Jobs = lazy(() => import('@/features/jobs/Jobs'));
const Scaling = lazy(() => import('@/features/monitoring/Scaling'));
const Install = lazy(() => import('@/features/resources/Install'));
const Stacks = lazy(() => import('@/features/stacks/Stacks'));
const Manager = lazy(() => import('@/features/resources/Manager'));
const RuntimeSettings = lazy(() => import('@/features/management/RuntimeSettings').then((module) => ({ default: module.RuntimeSettings })));
const HealthChecks = lazy(() => import('@/features/management/Inspection').then((module) => ({ default: module.HealthChecks })));
const Inspection = lazy(() => import('@/features/management/Inspection').then((module) => ({ default: module.Inspection })));
const ServerDetail = lazy(() => import('@/features/management/ServerDetail').then((module) => ({ default: module.ServerDetail })));
const Backups = lazy(() => import('@/features/management/Backups').then((module) => ({ default: module.Backups })));
const ContainerAccess = lazy(() => import('@/features/management/ContainerAccess').then((module) => ({ default: module.ContainerAccess })));
const Integrations = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.Integrations })));
const OAuthSetup = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.OAuthSetup })));
const RegistryForm = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.RegistryForm })));
const BackupStorage = lazy(() => import('@/features/management/BackupStorage').then((module) => ({ default: module.BackupStorage })));
const Onboarding = lazy(() => import('@/features/management/Onboarding').then((module) => ({ default: module.Onboarding })));
const ManagementPanel = lazy(() => import('@/features/management/Panel').then((module) => ({ default: module.ManagementPanel })));

export async function loadPage({ request }: Pick<LoaderFunctionArgs, 'request'>) {
  const response = await fetch(request.url, {
    credentials: 'same-origin',
    headers: { Accept: 'application/vnd.bumblecd.page+json' },
    signal: request.signal,
  });
  if (response.redirected) return redirectDocument(response.url);
  if (!response.ok) throw new Response(null, { status: response.status });
  return bootstrapSchema.parse(await response.json());
}

function RouteError() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : error ? 500 : 404;
  return (
    <main className="wg-page" role="alert">
      <h1>{status === 403 ? 'Access denied' : status === 404 ? 'Page not found' : 'Could not open this page'}</h1>
      <Link to="/">Back to dashboard</Link>
    </main>
  );
}

function Page({ component: Component }: { component: ComponentType<{ bootstrap: Bootstrap }> }) {
  const bootstrap = useRouteLoaderData<Bootstrap>('root')!;
  return <Component bootstrap={bootstrap} />;
}

function Auth({ component: Component }: { component: typeof SignIn }) {
  const scheme = useUiStore((state) => state.scheme);
  const toggleScheme = useUiStore((state) => state.toggleScheme);
  return <Component bootstrap={useRouteLoaderData<Bootstrap>('root')!} scheme={scheme} onToggleScheme={toggleScheme} />;
}

export const routes: RouteObject[] = [{
  id: 'root',
  loader: loadPage,
  shouldRevalidate: ({ currentUrl, nextUrl }) =>
    currentUrl.pathname !== nextUrl.pathname || currentUrl.search === nextUrl.search,
  Component: App,
  ErrorBoundary: RouteError,
  children: [
    { path: 'login', element: <Auth component={SignIn} /> },
    { path: 'setup', element: <Auth component={Setup} /> },
    { path: 'password/change', element: <Auth component={Account} /> },
    {
      Component: Workspace,
      children: [
        { index: true, element: <Page component={Dashboard} /> },
        { path: 'cluster', Component: Cluster },
        { path: 'operations', element: <Page component={Operations} /> },
        { path: 'monitoring', element: <Page component={Monitoring} /> },
        { path: 'stacks', handle: '/stacks/', children: [
          { index: true, element: <Page component={Stacks} /> },
          { path: 'save/:serviceId', element: <Page component={Stacks} /> },
          { path: ':stackId', element: <Page component={Stacks} /> },
          { path: ':stackId/create', element: <Page component={Stacks} /> },
          { path: 'runs/:runId', element: <Page component={Stacks} /> },
        ] },
        { path: 'servers', handle: '/servers/', children: [
          { index: true, element: <Page component={Servers} /> },
          { path: 'add', element: <Page component={Onboarding} /> },
          { path: ':serverId', element: <Page component={ServerDetail} /> },
        ] },
        { path: 'keys', handle: '/keys/', children: [
          { index: true, element: <Page component={ManagementPanel} /> },
          { path: 'add', element: <Page component={ManagementPanel} /> },
        ] },
        { path: 'audit', element: <Page component={ManagementPanel} /> },
        { path: 'upgrade', element: <Page component={ManagementPanel} /> },
        { path: 'team', element: <Page component={ManagementPanel} /> },
        { path: 'apps/notifications', element: <Page component={ManagementPanel} /> },
        { handle: integrationsPath, children: [
          { path: 'apps/integrations', element: <Page component={Integrations} /> },
          { path: 'apps/git-integrations/:provider/setup', element: <Page component={OAuthSetup} /> },
          { path: 'apps/connections/new/registry', element: <Page component={RegistryForm} /> },
          { path: 'apps/connections/:connectionId/edit', element: <Page component={RegistryForm} /> },
          { path: 'apps/backup-storage/new', element: <Page component={BackupStorage} /> },
          { path: 'apps/backup-storage/:storageId/edit', element: <Page component={BackupStorage} /> },
        ] },
        { path: 'apps', handle: '/apps/', children: [
          { index: true, element: <Page component={Projects} /> },
          { path: 'projects/new', element: <Page component={NameForm} /> },
          { path: 'projects/:projectId', element: <Page component={Projects} /> },
          { path: 'projects/:projectId/environments/new', element: <Page component={NameForm} /> },
          { path: 'environments/:environmentId', children: [
            { index: true, element: <Page component={Environment} /> },
            { path: 'new', element: <Page component={Catalog} /> },
            { path: 'new/templates/:template', element: <Page component={Install} /> },
            { path: 'new/databases/:engine', element: <Page component={ManagementPanel} /> },
            { path: 'new/:kind', element: <Page component={ManagementPanel} /> },
          ] },
          { path: ':serviceId', children: [
            { index: true, element: <Page component={Service} /> },
            { path: 'deployments/:jobId', element: <Page component={Deployment} /> },
            { path: 'edit', element: <Page component={ManagementPanel} /> },
            { path: 'delete', element: <Page component={ManagementPanel} /> },
            { path: 'webhooks', element: <Page component={ManagementPanel} /> },
            { path: 'domains/:domainId?', element: <Page component={ManagementPanel} /> },
            { path: 'variables', element: <Page component={RuntimeSettings} /> },
            { path: 'volumes', element: <Page component={RuntimeSettings} /> },
            { path: 'monitoring', element: <Page component={Monitoring} /> },
            { path: 'jobs', element: <Page component={Jobs} /> },
            { path: 'scaling', element: <Page component={Scaling} /> },
            { path: 'health-checks', element: <Page component={HealthChecks} /> },
            { path: 'history', element: <Page component={Inspection} /> },
            { path: 'logs', element: <Page component={Inspection} /> },
            { path: 'containers', element: <Page component={Inspection} /> },
            { path: 'terminal', element: <Page component={ContainerAccess} /> },
            { path: 'files', element: <Page component={ContainerAccess} /> },
            { path: 'manage', element: <Page component={Manager} /> },
            { path: 'backups', element: <Page component={Backups} /> },
          ] },
        ] },
      ],
    },
    { path: '*', element: <RouteError /> },
  ],
}];

export function createRouter(bootstrap: Bootstrap) {
  return createBrowserRouter(routes, { hydrationData: { loaderData: { root: bootstrap } } });
}
