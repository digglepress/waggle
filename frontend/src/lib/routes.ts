import {
  Bell, Boxes, Database, FolderKanban, GitBranch, House, KeyRound, Package,
  ScrollText, Server, Settings2, ShieldCheck, Users, type LucideIcon,
} from 'lucide-react';

import type { Bootstrap } from './api/contracts';

export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  staff?: boolean;
  superuser?: boolean;
};

export type NavGroup = { label: string; items: NavItem[] };

const managementPrefixes = ['/apps/notifications/', '/apps/git-integrations/', '/apps/connections/'];

export function isNavigationActive(href: string, path: string) {
  if (href === '/') return path === '/';
  if (href === '/apps/') {
    return path.startsWith('/apps/') && !managementPrefixes.some((prefix) => path.startsWith(prefix));
  }
  if (href === '/keys/') return path === '/keys/' || path.startsWith('/keys/');
  return path === href || path.startsWith(href);
}

export function navigationFor(bootstrap: Pick<Bootstrap, 'staff' | 'superuser'>): NavGroup[] {
  const groups: NavGroup[] = [{
    label: 'Platform',
    items: [
      { label: 'Dashboard', href: '/', icon: House },
      { label: 'Projects', href: '/apps/', icon: FolderKanban },
      { label: 'Servers', href: '/servers/', icon: Server },
      { label: 'Cluster', href: '/cluster/', icon: Boxes },
    ],
  }];
  if (bootstrap.staff) {
    groups.push({
      label: 'Operate',
      items: [
        { label: 'Notifications', href: '/apps/notifications/', icon: Bell },
        { label: 'Git integrations', href: '/apps/git-integrations/', icon: GitBranch },
        { label: 'Container registries', href: '/apps/connections/', icon: Package },
        { label: 'SSH keys', href: '/keys/', icon: KeyRound },
        { label: 'Audit log', href: '/audit/', icon: ScrollText },
      ],
    });
  }
  if (bootstrap.superuser) {
    groups.push({
      label: 'Admin',
      items: [
        { label: 'Control plane', href: '/upgrade/', icon: Settings2 },
        { label: 'Team', href: '/team/', icon: Users },
      ],
    });
  }
  return groups;
}

export function roleLabel(bootstrap: Pick<Bootstrap, 'staff' | 'superuser'>) {
  if (bootstrap.superuser) return 'Administrator';
  if (bootstrap.staff) return 'Operator';
  return 'Viewer';
}

const screenTitles: Record<Bootstrap['screen'], string> = {
  dashboard: 'Dashboard',
  projects: 'Projects',
  project: 'Project',
  environment: 'Environment',
  service: 'Service',
  catalog: 'Add a resource',
  newProject: 'New project',
  newEnvironment: 'New environment',
  deployment: 'Deployment',
  cluster: 'Cluster',
  servers: 'Servers',
  terminal: 'Terminal',
  files: 'Container files',
  backups: 'Backups',
  integrations: 'Git integrations',
  registries: 'Container registries',
  newRegistry: 'New registry connection',
  editRegistry: 'Edit registry connection',
  onboarding: 'Add server',
  serverDetail: 'Server',
  oauthSetup: 'OAuth setup',
  history: 'Deployments',
  logs: 'Logs',
  containers: 'Containers',
  health: 'Health checks',
  variables: 'Environment variables',
  volumes: 'Volumes',
  panel: 'Management',
};

export function screenTitle(screen: Bootstrap['screen']) {
  return screenTitles[screen];
}

export function documentTitle(crumbs: { label: string }[]) {
  return crumbs.length > 0 ? `${crumbs[crumbs.length - 1]!.label} · Waggle` : 'Waggle';
}

export function catalogIcons() {
  return { git: GitBranch, image: Package, database: Database, admin: ShieldCheck };
}
