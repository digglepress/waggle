import { lazy, Suspense } from 'react';
import { Boxes, Folder, House, Moon, Server, Sun } from 'lucide-react';

import { Catalog } from '@/features/projects/Catalog';
import { NameForm } from '@/features/projects/NameForm';
import { Cluster, Servers } from '@/features/dashboard/Infrastructure';
import { Dashboard } from '@/features/dashboard/Dashboard';
import { Environment, Projects } from '@/features/projects/Projects';
import { Deployment } from '@/features/services/Deployment';
import { Service } from '@/features/services/Service';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUiStore } from '@/stores/ui';
import { WaggleTheme } from '@/theme/WaggleTheme';
import {
  WaggleAlert, WaggleActionIcon, WaggleAppShell, WaggleBox, WaggleBurger, WaggleButton,
  WaggleSkeleton, WaggleContainer, WaggleGroup, WaggleNavLink, WaggleStack, WaggleText,
} from '@/ui';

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

const platform = [
  { href: '/', label: 'Dashboard', Icon: House },
  { href: '/apps/', label: 'Projects', Icon: Folder },
  { href: '/servers/', label: 'Servers', Icon: Server },
  { href: '/cluster/', label: 'Cluster', Icon: Boxes },
];
const management = [
  { href: '/apps/notifications/', label: 'Notifications' },
  { href: '/apps/git-integrations/', label: 'Git integrations' },
  { href: '/apps/connections/', label: 'Connections' },
  { href: '/keys/', label: 'SSH keys' },
  { href: '/audit/', label: 'Audit log' },
  { href: '/upgrade/', label: 'Control plane' },
];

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
    case 'dashboard': return <Dashboard />;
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
  const path = window.location.pathname;
  return (
    <WaggleTheme scheme={scheme}>
      <WaggleAppShell header={{ height: 58 }}
        navbar={{ width: 228, breakpoint: 'sm', collapsed: { mobile: !open } }} padding="lg">
        <WaggleAppShell.Header>
          <WaggleGroup justify="space-between" px="md" h="100%">
            <WaggleGroup>
              <WaggleBurger opened={open} onClick={toggleNavigation} hiddenFrom="sm" size="sm"
                aria-label="Toggle navigation" aria-expanded={open} aria-controls="waggle-navigation" />
              <Boxes aria-hidden size={21} />
              <WaggleText fw={750}>Waggle</WaggleText>
              <WaggleText  size="xs" visibleFrom="sm">{bootstrap.version}</WaggleText>
            </WaggleGroup>
            <WaggleGroup gap="xs">
              <WaggleActionIcon variant="default" onClick={toggleScheme}
                aria-label={scheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>
                {scheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              </WaggleActionIcon>
              <WaggleText size="sm" visibleFrom="sm">{bootstrap.username}</WaggleText>
              <form action={bootstrap.logout} method="post">
                <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                <WaggleButton type="submit" variant="default">Sign out</WaggleButton>
              </form>
            </WaggleGroup>
          </WaggleGroup>
        </WaggleAppShell.Header>
        <WaggleAppShell.Navbar id="waggle-navigation" component="nav" aria-label="Main navigation" p="sm">
          <WaggleStack gap={4}>
            {platform.map(({ href, label, Icon }) => (
              <WaggleNavLink key={href} href={href} label={label}
                active={href === '/' ? path === href : path.startsWith(href)} leftSection={<Icon size={17} />} />
            ))}
            {management.filter(({ href }) => bootstrap.staff || href === '/apps/notifications/').map(({ href, label }) => (
              <WaggleNavLink key={href} href={href} label={label} />
            ))}
            {bootstrap.superuser && <WaggleNavLink href="/team/" label="Team" />}
          </WaggleStack>
        </WaggleAppShell.Navbar>
        <WaggleAppShell.Main bg="var(--waggle-canvas)">
          <WaggleContainer size="xl" px={0}>
            <WaggleStack>
              {bootstrap.messages.map(({ text, level }, index) => (
                <WaggleAlert key={index} color={level === 'error' ? 'red' : level === 'success' ? 'green' : 'blue'}>{text}</WaggleAlert>
              ))}
              <WaggleBox><Suspense fallback={<WaggleSkeleton height={120} />}><Page bootstrap={bootstrap} /></Suspense></WaggleBox>
            </WaggleStack>
          </WaggleContainer>
        </WaggleAppShell.Main>
      </WaggleAppShell>
    </WaggleTheme>
  );
}
