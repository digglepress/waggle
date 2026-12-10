import { lazy, Suspense, useEffect } from 'react';

import { Catalog } from '@/features/projects/Catalog';
import { NameForm } from '@/features/projects/NameForm';
import { Cluster, Servers } from '@/features/dashboard/Infrastructure';
import { Dashboard } from '@/features/dashboard/Dashboard';
import { Environment, Projects } from '@/features/projects/Projects';
import { Deployment } from '@/features/services/Deployment';
import { Service } from '@/features/services/Service';
import type { Bootstrap } from '@/lib/api/contracts';
import { documentTitle } from '@/lib/routes';
import { useUiStore } from '@/stores/ui';
import { WaggleTheme } from '@/theme/WaggleTheme';
import { AppFrame, LoadingState, WaggleBox } from '@/ui';

const RuntimeSettings = lazy(() => import('@/features/management/RuntimeSettings').then((module) => ({ default: module.RuntimeSettings })));
const HealthChecks = lazy(() => import('@/features/management/Inspection').then((module) => ({ default: module.HealthChecks })));
const Inspection = lazy(() => import('@/features/management/Inspection').then((module) => ({ default: module.Inspection })));
const ServerDetail = lazy(() => import('@/features/management/ServerDetail').then((module) => ({ default: module.ServerDetail })));
const Backups = lazy(() => import('@/features/management/Backups').then((module) => ({ default: module.Backups })));
const ContainerAccess = lazy(() => import('@/features/management/ContainerAccess').then((module) => ({ default: module.ContainerAccess })));
const Integrations = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.Integrations })));
const OAuthSetup = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.OAuthSetup })));
const Registries = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.Registries })));
const RegistryForm = lazy(() => import('@/features/management/Integrations').then((module) => ({ default: module.RegistryForm })));
const Onboarding = lazy(() => import('@/features/management/Onboarding').then((module) => ({ default: module.Onboarding })));
const ManagementPanel = lazy(() => import('@/features/management/Panel').then((module) => ({ default: module.ManagementPanel })));

function Page({ bootstrap }: { bootstrap: Bootstrap }) {
  switch (bootstrap.screen) {
    case 'catalog': return <Catalog bootstrap={bootstrap} />;
    case 'newProject':
    case 'newEnvironment': return <NameForm bootstrap={bootstrap} />;
    case 'cluster': return <Cluster />;
    case 'servers': return <Servers bootstrap={bootstrap} />;
    case 'variables':
    case 'volumes': return <RuntimeSettings bootstrap={bootstrap} />;
    case 'health': return <HealthChecks bootstrap={bootstrap} />;
    case 'history':
    case 'logs':
    case 'containers': return <Inspection bootstrap={bootstrap} />;
    case 'terminal':
    case 'files': return <ContainerAccess bootstrap={bootstrap} />;
    case 'backups': return <Backups bootstrap={bootstrap} />;
    case 'integrations': return <Integrations bootstrap={bootstrap} />;
    case 'registries': return <Registries />;
    case 'newRegistry':
    case 'editRegistry': return <RegistryForm bootstrap={bootstrap} />;
    case 'oauthSetup': return <OAuthSetup bootstrap={bootstrap} />;
    case 'serverDetail': return <ServerDetail bootstrap={bootstrap} />;
    case 'onboarding': return <Onboarding bootstrap={bootstrap} />;
    case 'panel': return <ManagementPanel bootstrap={bootstrap} />;
    case 'dashboard': return <Dashboard bootstrap={bootstrap} />;
    case 'project':
    case 'projects': return <Projects bootstrap={bootstrap} />;
    case 'environment': return <Environment bootstrap={bootstrap} />;
    case 'deployment': return <Deployment bootstrap={bootstrap} />;
    case 'service': return <Service bootstrap={bootstrap} />;
  }
}

export function App({ bootstrap }: { bootstrap: Bootstrap }) {
  const scheme = useUiStore((state) => state.scheme);
  const toggleScheme = useUiStore((state) => state.toggleScheme);
  const open = useUiStore((state) => state.navigationOpen);
  const toggleNavigation = useUiStore((state) => state.toggleNavigation);
  const closeNavigation = useUiStore((state) => state.closeNavigation);
  const path = window.location.pathname;

  useEffect(() => {
    document.title = documentTitle(bootstrap.breadcrumbs);
  }, [bootstrap.breadcrumbs]);

  return (
    <WaggleTheme scheme={scheme}>
      <AppFrame
        bootstrap={bootstrap}
        path={path}
        scheme={scheme}
        navigationOpen={open}
        onToggleNavigation={toggleNavigation}
        onCloseNavigation={closeNavigation}
        onToggleScheme={toggleScheme}
        breadcrumbs={bootstrap.breadcrumbs}
        tabs={bootstrap.tabs}
        messages={bootstrap.messages}
      >
        <WaggleBox>
          <Suspense fallback={<LoadingState label="Loading page" />}>
            <Page bootstrap={bootstrap} />
          </Suspense>
        </WaggleBox>
      </AppFrame>
    </WaggleTheme>
  );
}
