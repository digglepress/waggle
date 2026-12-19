import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import {
  Activity, Check, Copy, Database, ExternalLink, FileText, GitBranch, Globe,
  Layers, Package, Plus, RefreshCw, Rocket, SearchX,
} from 'lucide-react';
import { z } from 'zod';

import { errorDescription, request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { deploymentSchema, operationSchema, serviceSchema } from '@/lib/api/contracts';
import { useMediaQuery, useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, FilterChips, LoadingState, MissingState, PageHeader, PartialNotice,
  ReplicaGauge, SearchField, StatusBadge, StatusBand, BumbleCDAlert, BumbleCDButton, BumbleCDGroup,
} from '@/ui';

import { EnvironmentPolicy, policySchema } from './EnvironmentPolicy';

const envDeploymentSchema = deploymentSchema.extend({
  operation: z.string().default('deploy'),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

const envServiceSchema = serviceSchema.extend({
  replicas: z.number().default(1),
  revision: z.string().default(''),
  database_engine: z.string().default(''),
  database_label: z.string().default(''),
  discovery: z.string().optional(),
  database_host: z.string().default(''),
  git_branch: z.string().default(''),
  latest_deployment: envDeploymentSchema.nullable(),
  live: z.object({ running: z.number(), desired: z.number() }).nullable().default(null),
});

const environmentDetailSchema = z.object({
  id: z.number(),
  name: z.string(),
  slug: z.string().default(''),
  project: z.object({ id: z.number(), name: z.string(), slug: z.string().default('') }),
  siblings: z.array(z.object({ id: z.number(), name: z.string(), slug: z.string().default('') })).default([]),
  cluster_ready: z.boolean().default(true),
  services: z.array(envServiceSchema),
  policy: policySchema.optional(),
});

type EnvService = z.infer<typeof envServiceSchema>;
type StateFilter = 'all' | 'running' | 'attention' | 'undeployed';
type KindFilter = 'all' | 'app' | 'database';

const queuedSchema = z.object({ deployment: deploymentSchema });

function resourceKind(service: EnvService): 'database' | 'git' | 'image' {
  if (service.database_engine) return 'database';
  if (service.repository) return 'git';
  return 'image';
}

function resourceKindLabel(service: EnvService) {
  if (service.database_engine) return service.database_label || service.database_engine;
  if (service.repository) return 'Git repository';
  return 'Container image';
}

function runtimeSummary(service: EnvService, clusterReady: boolean): {
  category: Exclude<StateFilter, 'all'>;
  state: string;
  label: string;
} {
  if (!service.live && !service.latest_deployment) {
    return { category: 'undeployed', state: 'not-deployed', label: 'Not deployed' };
  }
  if (!clusterReady) {
    return {
      category: service.latest_deployment?.state === 'failed' ? 'attention' : 'running',
      state: 'unavailable',
      label: 'Swarm offline',
    };
  }
  if (service.live) {
    if (service.live.desired === 0) {
      return { category: 'attention', state: 'stopped', label: 'Stopped' };
    }
    if (service.live.running === service.live.desired) {
      return { category: 'running', state: 'running', label: 'Running' };
    }
    if (service.live.running > 0) {
      return { category: 'attention', state: 'converging', label: 'Converging' };
    }
    return { category: 'attention', state: 'failed', label: 'Down' };
  }
  const latest = service.latest_deployment!;
  if (latest.state === 'failed') {
    return { category: 'attention', state: 'failed', label: 'Deploy failed' };
  }
  if (latest.state === 'queued' || latest.state === 'running' || latest.state === 'converging') {
    return { category: 'attention', state: latest.state, label: latest.state_label };
  }
  return { category: 'attention', state: 'stopped', label: 'Not running' };
}

function formatRepository(url: string) {
  return url.replace(/^https?:\/\//i, '').replace(/\.git$/i, '');
}

function formatOperation(operation: string) {
  switch (operation) {
    case 'deploy': return 'Deploy';
    case 'restart': return 'Restart';
    case 'stop': return 'Stop';
    case 'rollback': return 'Rollback';
    case 'no_cache': return 'Rebuild';
    default: return operation;
  }
}

function formatRelativeTime(iso?: string) {
  if (!iso) return '';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - parsed) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(parsed).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function ResourceIcon({ kind }: { kind: 'database' | 'git' | 'image' }) {
  return (
    <span className="wg-resource-icon" data-kind={kind} aria-hidden="true">
      {kind === 'database'
        ? <Database size={15} strokeWidth={1.75} />
        : kind === 'git'
          ? <GitBranch size={15} strokeWidth={1.75} />
          : <Package size={15} strokeWidth={1.75} />}
    </span>
  );
}

function CopyAddressButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* Clipboard API may be unavailable in restricted contexts. */
    }
  }

  return (
    <button
      type="button"
      className="wg-copy-btn"
      onClick={() => void copy()}
      aria-label={copied ? `Copied ${value}` : `Copy ${value}`}
      title={copied ? 'Copied' : 'Copy private Swarm DNS'}
    >
      {copied ? <Check size={12} strokeWidth={2} aria-hidden="true" /> : <Copy size={12} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  );
}

function SourceCell({ service }: { service: EnvService }) {
  const kind = resourceKind(service);
  const host = service.discovery || service.database_host;
  const dns = host && host + ':' + service.port;
  const address = dns && (
    <div className="wg-env-dns">
      <code title={dns}>{dns}</code>
      <CopyAddressButton value={dns} />
    </div>
  );
  if (kind === 'git') {
    const shortRepo = formatRepository(service.repository);
    return (
      <div className="wg-env-source">
        <code className="wg-env-source-code" title={service.repository}>{shortRepo}</code>
        {(service.git_branch || service.revision) && (
          <div className="wg-env-source-meta">
            {service.git_branch && (
              <span className="wg-env-branch">
                <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
                {service.git_branch}
              </span>
            )}
            {service.revision && <span className="wg-mono">{service.revision.slice(0, 7)}</span>}
          </div>
        )}
        {address}
      </div>
    );
  }
  return (
    <div className="wg-env-source">
      <code className="wg-env-source-code" title={service.image || undefined}>
        {service.image || '—'}
      </code>
      {address}
    </div>
  );
}

function DomainsCell({ service, scheme }: { service: EnvService; scheme: string }) {
  if (service.domains.length > 0) {
    return (
      <div className="wg-domain-list">
        {service.domains.map((domain) => (
          <span className="wg-domain" key={domain}>
            <span>{domain}</span>
            <a href={`${scheme}://${domain}`} target="_blank" rel="noreferrer" aria-label={`Open ${domain}`}>
              <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
            </a>
          </span>
        ))}
      </div>
    );
  }
  return <span className="wg-help">{service.database_engine ? 'Private Swarm DNS' : 'Not routed'}</span>;
}

function RuntimeCell({ service, clusterReady }: { service: EnvService; clusterReady: boolean }) {
  const summary = runtimeSummary(service, clusterReady);
  return (
    <div className="wg-env-runtime">
      {clusterReady && service.live && service.live.desired > 0 ? (
        <>
          <ReplicaGauge running={service.live.running} desired={service.live.desired} />
          <StatusBadge state={summary.state} label={summary.label} />
        </>
      ) : (
        <StatusBadge state={summary.state} label={summary.label} />
      )}
    </div>
  );
}

function RolloutCell({ service }: { service: EnvService }) {
  const latest = service.latest_deployment;
  if (!latest) return <span className="wg-help">Never deployed</span>;
  const when = formatRelativeTime(latest.updated_at || latest.created_at);
  return (
    <Link className="wg-env-rollout" to={`/apps/${service.id}/deployments/${latest.id}/`}>
      <StatusBadge state={latest.state} label={latest.state_label} />
      <span className="wg-env-rollout-meta">
        #{latest.id} · {formatOperation(latest.operation)}{when ? ` · ${when}` : ''}
      </span>
    </Link>
  );
}

function ServiceActions({
  service, staff, deployingId, onDeploy,
}: {
  service: EnvService;
  staff: boolean;
  deployingId?: number;
  onDeploy: (serviceId: number) => void;
}) {
  const isBusy = deployingId === service.id;
  const undeployed = !service.live && !service.latest_deployment;
  return (
    <BumbleCDGroup gap="xs" justify="flex-end" wrap="nowrap">
      {staff && undeployed && (
        <BumbleCDButton
          size="xs"
          loading={isBusy}
          disabled={deployingId !== undefined}
          leftSection={<Rocket size={13} strokeWidth={1.75} />}
          onClick={() => onDeploy(service.id)}
        >
          Deploy
        </BumbleCDButton>
      )}
      {staff && !undeployed && (
        <BumbleCDButton
          component={Link}
          to={`/apps/${service.id}/logs/`}
          variant="default"
          size="xs"
          leftSection={<FileText size={13} strokeWidth={1.75} />}
        >
          Logs
        </BumbleCDButton>
      )}
      <BumbleCDButton component={Link} to={`/apps/${service.id}/`} variant="default" size="xs">
        Open
      </BumbleCDButton>
    </BumbleCDGroup>
  );
}

export function Environment({ bootstrap }: { bootstrap: Bootstrap }) {
  const navigate = useNavigate();
  const base = `/apps/environments/${bootstrap.id}/`;
  const { data, error, loading, refreshing, reload } = useResource(`environments/${bootstrap.id}/`, environmentDetailSchema);
  const [query, setQuery] = useUrlFilter('q');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [deployingId, setDeployingId] = useState<number>();
  const [actionError, setActionError] = useState('');
  const isCompact = useMediaQuery('(max-width: 767px)');

  const needle = query.trim().toLowerCase();
  const scheme = bootstrap.route_tls ? 'https' : 'http';
  const allServices = data?.services ?? [];
  const clusterReady = data?.cluster_ready ?? true;

  const appCount = allServices.filter((s) => !s.database_engine).length;
  const dbCount = allServices.filter((s) => !!s.database_engine).length;
  const hasMixedKinds = appCount > 0 && dbCount > 0;

  const runningCount = allServices.filter((s) => runtimeSummary(s, clusterReady).category === 'running').length;
  const attentionCount = allServices.filter((s) => runtimeSummary(s, clusterReady).category === 'attention').length;
  const undeployedCount = allServices.filter((s) => runtimeSummary(s, clusterReady).category === 'undeployed').length;

  const totalRunning = allServices.reduce((sum, s) => sum + (s.live?.running ?? 0), 0);
  const totalDesired = allServices.reduce((sum, s) => sum + (s.live?.desired ?? 0), 0);
  const totalDomains = allServices.reduce((sum, s) => sum + s.domains.length, 0);
  const routedServices = allServices.filter((s) => s.domains.length > 0).length;

  const visible = allServices.filter((service) => {
    if (needle) {
      const haystack = [
        service.slug,
        service.image,
        service.repository,
        service.database_label,
        service.database_engine,
        ...service.domains,
        ...service.tags,
      ].join(' ').toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    if (kindFilter === 'app' && service.database_engine) return false;
    if (kindFilter === 'database' && !service.database_engine) return false;
    if (stateFilter !== 'all' && runtimeSummary(service, clusterReady).category !== stateFilter) return false;
    return true;
  });

  async function quickDeploy(serviceId: number) {
    if (deployingId !== undefined) return;
    setActionError('');
    setDeployingId(serviceId);
    try {
      const body = { operation: operationSchema.parse('deploy') };
      const result = await request(`services/${serviceId}/actions/`, queuedSchema, undefined, { body, csrf: bootstrap.csrf });
      void navigate(`/apps/${serviceId}/deployments/${result.deployment.id}/`);
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unable to queue the deployment.');
      setDeployingId(undefined);
    }
  }

  function clearFilters() {
    setQuery('');
    setStateFilter('all');
    setKindFilter('all');
  }

  const healthTone = !clusterReady
    ? 'danger'
    : attentionCount > 0
      ? 'danger'
      : runningCount > 0 && runningCount === allServices.length
        ? 'success'
        : undefined;

  return (
    <div className="wg-environment-page">
      <PageHeader
        eyebrow={data ? data.project.name : 'Environment'}
        title={data?.name ?? 'Environment'}
        description={data ? `Workloads, routing, and live Swarm convergence in ${data.name}.` : undefined}
        actions={(
          <>
            <BumbleCDButton
              variant="default"
              onClick={reload}
              disabled={loading || refreshing}
              leftSection={<RefreshCw size={15} strokeWidth={1.75} />}
            >
              Refresh
            </BumbleCDButton>
            {data?.policy && <EnvironmentPolicy key={data.policy.version} policy={data.policy} id={data.id} csrf={bootstrap.csrf} reload={reload} />}
            {bootstrap.staff && (
              <BumbleCDButton component={Link} to={base + 'new/'} leftSection={<Plus size={15} strokeWidth={1.75} />}>
                Add a resource
              </BumbleCDButton>
            )}
          </>
        )}
        meta={data && (
          <>
            <StatusBadge
              state={clusterReady ? 'ready' : 'unavailable'}
              label={clusterReady ? 'Swarm ready' : 'Swarm unavailable'}
            />
            {data.policy && <span className="wg-page-meta-item" title={data.policy.network}>
              {data.policy.private ? 'Private network' : 'Shared network'}
            </span>}
            {data.slug && <span className="wg-page-meta-item wg-mono">/{data.slug}</span>}
            <span className="wg-page-meta-item wg-mono">
              {allServices.length} {allServices.length === 1 ? 'resource' : 'resources'}
            </span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {error && !data && (error.status === 404
        ? <MissingState description={errorDescription(error)} />
        : <ErrorState title="Environment unavailable" description={errorDescription(error)} onRetry={reload} />)}
      {error && data && <PartialNotice onRetry={reload}>Some environment data may be out of date.</PartialNotice>}
      {loading && <LoadingState label="Loading environment" />}

      {data && (
        <>
          {!clusterReady && (
            <BumbleCDAlert color="yellow" title="Swarm status is unavailable">
              The control plane cannot reach the Docker Swarm socket right now. Live replica counts may be stale.
            </BumbleCDAlert>
          )}
          {actionError && <BumbleCDAlert color="red" title="Operation not queued">{actionError}</BumbleCDAlert>}

          {data.siblings.length > 1 && (
            <nav className="wg-env-bar" aria-label="Project environments">
              <span className="wg-env-bar-label">Environments</span>
              <div className="wg-env-bar-pills">
                {data.siblings.map((env) => (
                  <Link
                    key={env.id}
                    className="wg-env-pill"
                    to={`/apps/environments/${env.id}/`}
                    aria-current={env.id === data.id ? 'page' : undefined}
                  >
                    {env.name}
                  </Link>
                ))}
              </div>
              <Link className="wg-env-bar-project" to={`/apps/projects/${data.project.id}/`}>
                All in {data.project.name} →
              </Link>
            </nav>
          )}

          {allServices.length > 0 && (
            <>
              <StatusBand
                label="Environment telemetry"
                items={[
                  {
                    label: 'Healthy workloads',
                    value: `${runningCount} / ${allServices.length}`,
                    hint: !clusterReady
                      ? 'Swarm socket unreachable'
                      : attentionCount > 0
                        ? `${attentionCount} needing attention`
                        : undeployedCount === allServices.length
                          ? 'Ready to deploy'
                          : 'All deployed workloads healthy',
                    icon: <Activity size={13} strokeWidth={1.75} />,
                    tone: healthTone,
                  },
                  {
                    label: 'Live replicas',
                    value: clusterReady ? `${totalRunning} / ${totalDesired}` : '—',
                    hint: totalDesired > 0 ? 'Active Swarm tasks' : 'No active replicas scheduled',
                    icon: <Activity size={13} strokeWidth={1.75} />,
                  },
                  {
                    label: 'Resources',
                    value: allServices.length,
                    hint: `${appCount} ${appCount === 1 ? 'app' : 'apps'} · ${dbCount} ${dbCount === 1 ? 'database' : 'databases'}`,
                    icon: <Layers size={13} strokeWidth={1.75} />,
                  },
                  {
                    label: 'Routed ingress',
                    value: totalDomains,
                    hint: routedServices > 0
                      ? `${routedServices} exposed ${routedServices === 1 ? 'service' : 'services'}`
                      : 'Private Swarm DNS only',
                    icon: <Globe size={13} strokeWidth={1.75} />,
                  },
                ]}
              />

              <div className="wg-toolbar">
                <SearchField
                  value={query}
                  onChange={setQuery}
                  label="Search resources"
                  placeholder="Filter by name, image, domain, or tag…"
                />
                <FilterChips
                  label="Runtime status filter"
                  value={stateFilter}
                  onChange={setStateFilter}
                  options={[
                    { value: 'all', label: 'All', count: allServices.length },
                    { value: 'running', label: 'Running', count: runningCount },
                    { value: 'attention', label: 'Attention', count: attentionCount },
                    { value: 'undeployed', label: 'Not deployed', count: undeployedCount },
                  ]}
                />
                {hasMixedKinds && (
                  <FilterChips
                    label="Resource type filter"
                    value={kindFilter}
                    onChange={setKindFilter}
                    options={[
                      { value: 'all', label: 'All types' },
                      { value: 'app', label: 'Apps', count: appCount },
                      { value: 'database', label: 'Databases', count: dbCount },
                    ]}
                  />
                )}
                <span className="wg-spacer" />
                <span className="wg-count">{visible.length} of {allServices.length} shown</span>
              </div>
            </>
          )}

          {allServices.length === 0 ? (
            <>
              <EmptyState
                icon={<Layers size={20} strokeWidth={1.75} />}
                title="This environment is empty"
                description="Add a Git repository, a container image, or a managed database to start deploying."
                actions={bootstrap.staff && (
                  <>
                    <BumbleCDButton component={Link} to={base + 'new/'}>Add a resource</BumbleCDButton>
                    <BumbleCDButton component={Link} to={base + 'new/git/'} variant="default">Deploy from Git</BumbleCDButton>
                  </>
                )}
              />
              {bootstrap.staff && (
                <div className="wg-env-launchpad" aria-label="Quick start resource types">
                  <Link className="wg-env-launch-card" to={base + 'new/git/'}>
                    <span className="wg-env-launch-title">
                      <GitBranch size={16} strokeWidth={1.75} aria-hidden="true" />
                      Git repository
                    </span>
                    <p className="wg-env-launch-desc">
                      Connect a repository and build directly from a Dockerfile with live build logs.
                    </p>
                  </Link>
                  <Link className="wg-env-launch-card" to={base + 'new/registry/'}>
                    <span className="wg-env-launch-title">
                      <Package size={16} strokeWidth={1.75} aria-hidden="true" />
                      Container image
                    </span>
                    <p className="wg-env-launch-desc">
                      Run a prebuilt image from Docker Hub or a configured private registry.
                    </p>
                  </Link>
                  <Link className="wg-env-launch-card" to={base + 'new/'}>
                    <span className="wg-env-launch-title">
                      <Database size={16} strokeWidth={1.75} aria-hidden="true" />
                      Managed database
                    </span>
                    <p className="wg-env-launch-desc">
                      Provision PostgreSQL, MySQL, Redis, MongoDB, or ClickHouse on private Swarm DNS.
                    </p>
                  </Link>
                </div>
              )}
            </>
          ) : visible.length === 0 ? (
            <EmptyState
              icon={<SearchX size={20} strokeWidth={1.75} />}
              title="No matching resources"
              description="No services or databases match the active filters."
              actions={
                <BumbleCDButton variant="default" onClick={clearFilters}>
                  Clear filter
                </BumbleCDButton>
              }
            />
          ) : isCompact ? (
            <section className="wg-env-card-list" aria-label="Environment resources">
              {visible.map((service) => {
                const kind = resourceKind(service);
                return (
                  <article className="wg-env-card" key={service.id}>
                    <div className="wg-env-card-head">
                      <div className="wg-env-service">
                        <ResourceIcon kind={kind} />
                        <div className="wg-env-service-copy">
                          <Link className="wg-env-service-name" to={`/apps/${service.id}/`}>{service.slug}</Link>
                          <span className="wg-env-service-sub">
                            {resourceKindLabel(service)} · <span className="wg-mono">:{service.port}</span>
                          </span>
                        </div>
                      </div>
                      <RuntimeCell service={service} clusterReady={clusterReady} />
                    </div>

                    {service.tags.length > 0 && (
                      <div className="wg-env-tags">
                        {service.tags.map((tag) => <span className="wg-env-tag" key={tag}>{tag}</span>)}
                      </div>
                    )}

                    <div className="wg-env-card-facts">
                      <div className="wg-env-card-fact">
                        <span className="wg-env-card-fact-label">
                          {kind === 'database' ? 'Image & private address' : 'Source'}
                        </span>
                        <SourceCell service={service} />
                      </div>
                      <div className="wg-env-card-fact">
                        <span className="wg-env-card-fact-label">Routing</span>
                        <DomainsCell service={service} scheme={scheme} />
                      </div>
                    </div>

                    <div className="wg-env-card-foot">
                      <RolloutCell service={service} />
                      <ServiceActions
                        service={service}
                        staff={bootstrap.staff}
                        deployingId={deployingId}
                        onDeploy={(id) => void quickDeploy(id)}
                      />
                    </div>
                  </article>
                );
              })}
            </section>
          ) : (
            <div className="wg-table-wrap">
              <table className="wg-table">
                <thead>
                  <tr>
                    <th scope="col">Resource</th>
                    <th scope="col">Source &amp; endpoint</th>
                    <th scope="col">Routing</th>
                    <th scope="col">Runtime</th>
                    <th scope="col">Latest rollout</th>
                    <th scope="col" className="wg-numeric"><span className="wg-visually-hidden">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((service) => {
                    const kind = resourceKind(service);
                    return (
                      <tr key={service.id}>
                        <td>
                          <div className="wg-env-service">
                            <ResourceIcon kind={kind} />
                            <div className="wg-env-service-copy">
                              <div className="wg-env-service-head">
                                <Link className="wg-env-service-name" to={`/apps/${service.id}/`}>{service.slug}</Link>
                              </div>
                              <span className="wg-env-service-sub">
                                {resourceKindLabel(service)} · <span className="wg-mono">:{service.port}</span>
                              </span>
                              {service.tags.length > 0 && (
                                <div className="wg-env-tags">
                                  {service.tags.map((tag) => <span className="wg-env-tag" key={tag}>{tag}</span>)}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td><SourceCell service={service} /></td>
                        <td><DomainsCell service={service} scheme={scheme} /></td>
                        <td><RuntimeCell service={service} clusterReady={clusterReady} /></td>
                        <td><RolloutCell service={service} /></td>
                        <td className="wg-numeric">
                          <ServiceActions
                            service={service}
                            staff={bootstrap.staff}
                            deployingId={deployingId}
                            onDeploy={(id) => void quickDeploy(id)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
