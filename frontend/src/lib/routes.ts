import {
  Activity, Bell, Boxes, Workflow, Database, FolderKanban, GitBranch, House, KeyRound, Layers, Package,
  Plug, ScrollText, Server, Settings2, ShieldCheck, Users, type LucideIcon,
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

export const integrationsPath = '/apps/integrations/';

export function navigationFor(bootstrap: Pick<Bootstrap, 'staff' | 'superuser' | 'owner' | 'canMonitor' | 'integrationPermissions' | 'stackPermissions'>): NavGroup[] {
  const groups: NavGroup[] = [{
    label: 'Platform',
    items: [
      { label: 'Dashboard', href: '/', icon: House },
      { label: 'Projects', href: '/apps/', icon: FolderKanban },
      ...(bootstrap.stackPermissions?.includes('view') ? [{ label: 'Stacks', href: '/stacks/', icon: Layers }] : []),
      { label: 'Servers', href: '/servers/', icon: Server },
      { label: 'Cluster', href: '/cluster/', icon: Boxes },
      ...(bootstrap.owner ? [{ label: 'Operations', href: '/operations/', icon: Workflow }] : []),
      ...(bootstrap.canMonitor ? [{ label: 'Monitoring', href: '/monitoring/', icon: Activity }] : []),
    ],
  }];
  if (bootstrap.staff) {
    const showIntegrations = bootstrap.integrationPermissions.some((code) =>
      code === 'integrations.manage' || code === 'backups.view',
    );
    groups.push({
      label: 'Operate',
      items: [
        { label: 'Notifications', href: '/apps/notifications/', icon: Bell },
        ...(showIntegrations ? [{ label: 'Integrations', href: integrationsPath, icon: Plug }] : []),
        { label: 'SSH keys', href: '/keys/', icon: KeyRound },
        { label: 'Audit log', href: '/audit/', icon: ScrollText },
      ],
    });
  }
  if (bootstrap.superuser || bootstrap.owner) {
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

export function roleLabel(bootstrap: Pick<Bootstrap, 'staff' | 'superuser' | 'owner'>) {
  if (bootstrap.superuser) return 'Administrator';
  if (bootstrap.staff) return 'Operator';
  return 'Viewer';
}

const screenTitles: Record<Bootstrap['screen'], string> = {
  login: 'Sign in',
  setup: 'Create administrator',
  account: 'Account',
  dashboard: 'Dashboard',
  projects: 'Projects',
  stacks: 'Stacks',
  project: 'Project',
  environment: 'Environment',
  service: 'Service',
  install: 'Install resource', manage: 'Manage',
  catalog: 'Add a resource',
  newProject: 'New project',
  newEnvironment: 'New environment',
  deployment: 'Deployment',
  cluster: 'Cluster',
  operations: 'Operations',
  monitoring: 'Monitoring',
  jobs: 'Jobs',
  scaling: 'Scaling',
  servers: 'Servers',
  terminal: 'Terminal',
  files: 'Container files',
  backups: 'Backups',
  integrations: 'Integrations',
  newRegistry: 'New registry connection',
  editRegistry: 'Edit registry connection',
  newBackupStorage: 'New S3 connection',
  editBackupStorage: 'Edit S3 connection',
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
  return crumbs.length > 0 ? `${crumbs[crumbs.length - 1]!.label} · BumbleCD` : 'BumbleCD';
}

export function catalogIcons() {
  return { git: GitBranch, image: Package, database: Database, admin: ShieldCheck };
}
