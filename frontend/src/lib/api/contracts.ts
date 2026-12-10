import { z } from 'zod';

export const breadcrumbSchema = z.object({
  label: z.string(),
  href: z.string().nullable().default(null),
});

export const resourceTabSchema = z.object({
  label: z.string(),
  href: z.string(),
  current: z.boolean().default(false),
});

export const bootstrapSchema = z.object({
  screen: z.enum(['dashboard', 'projects', 'project', 'environment', 'service', 'catalog', 'newProject', 'newEnvironment', 'deployment', 'cluster', 'servers',
    'terminal', 'files', 'backups', 'integrations', 'registries', 'newRegistry', 'editRegistry', 'onboarding', 'serverDetail', 'oauthSetup', 'history', 'logs', 'containers', 'health', 'variables', 'volumes', 'panel']),
  id: z.number().nullable(),
  panelPath: z.string().nullable().default(null),
  provider: z.string().nullable().default(null),
  jobId: z.number().nullable().default(null),
  csrf: z.string().min(1),
  username: z.string(),
  staff: z.boolean(),
  superuser: z.boolean(),
  version: z.string(),
  messages: z.array(z.object({ text: z.string(), level: z.string() })).default([]),
  breadcrumbs: z.array(breadcrumbSchema).default([]),
  tabs: z.array(resourceTabSchema).default([]),
  route_tls: z.boolean().default(false),
  login: z.string(),
  logout: z.string(),
});

export type Bootstrap = z.infer<typeof bootstrapSchema>;
export type Breadcrumb = z.infer<typeof breadcrumbSchema>;
export type ResourceTabData = z.infer<typeof resourceTabSchema>;

export const deploymentSchema = z.object({
  id: z.number(),
  state: z.string(),
  state_label: z.string(),
});

export const serviceSchema = z.object({
  id: z.number(),
  slug: z.string(),
  project: z.string(),
  environment: z.string(),
  image: z.string(),
  repository: z.string(),
  port: z.number(),
  domains: z.array(z.string()),
  tags: z.array(z.string()),
  latest_deployment: deploymentSchema.nullable(),
});

export const operationSchema = z.enum(['deploy', 'stop', 'restart', 'no_cache']);
export type Operation = z.infer<typeof operationSchema>;
