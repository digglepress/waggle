import { RefreshCw } from 'lucide-react';
import { z } from 'zod';

import { Events, eventsSchema, useRuntimeRefresh } from '@/features/services/Runtime';
import { errorDescription, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useUrlFilter } from '@/lib/hooks';
import {
  EmptyState, ErrorState, LoadingState, PageHeader, PartialNotice, Section, StatusBadge, StatusBand,
  BumbleCDAlert, BumbleCDButton, BumbleCDCard, BumbleCDGroup, BumbleCDNativeSelect, BumbleCDSimpleGrid,
  BumbleCDStack, BumbleCDText,
} from '@/ui';
import styles from './Monitoring.module.css';

const optional = z.number().nullish();
export const point = z.object({
  at: z.string(), cpu: optional, memory: optional, disk: optional, requests: optional, latency: optional,
  errors: optional, rx_rate: optional, tx_rate: optional, running: optional, desired: optional,
});
const monitoring = z.object({
  name: z.string().optional(), stale: z.boolean(), history: z.array(point), events: eventsSchema,
  replacements: optional,
  nodes: z.array(z.object({
    name: z.string(), state: z.string(), availability: z.string(), cpu: optional, memory: optional,
    disk: optional, memory_total: optional, disk_total: optional, cpu_total: z.number(),
    capacity_memory: z.number(), reserved_cpu: z.number(), reserved_memory: z.number(),
  })).optional(),
  replicas: z.array(z.object({
    slot: z.number(), task: z.string(), cpu: optional, memory: optional, rx_rate: optional, tx_rate: optional,
  })).optional(),
});
type Point = z.infer<typeof point>;
type Reading = number | null | undefined;
const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const format = (n: Reading, unit: string) => n == null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: 3 }) + unit;
const percent = (n: Reading, total: Reading) => n == null || !total ? '—' : Math.round(n * 100 / total) + '%';
const rate = (n: Reading) => n != null && n >= 1024 ? format(n / 1024, ' KiB/s') : format(n, ' B/s');

function History({ label, points, field, unit }: {
  label: string; points: Point[]; field: Exclude<keyof Point, 'at'>; unit: string;
}) {
  const values = points.map(p => p[field]);
  const peak = Math.max(0, ...values.map(v => v ?? 0));
  const start = points[0], end = points.at(-1);
  if (!start || !end) return null;
  const first = Date.parse(start.at);
  const duration = Math.max(1, Date.parse(end.at) - first);
  const display = unit === ' B/s' ? rate : (value: Reading) => format(value, unit);
  // Leave gaps for missing samples instead of graphing them as zero.
  const path = points.map((p, i) => {
    const value = values[i];
    if (value == null) return '';
    const at = Date.parse(p.at);
    const move = values[i - 1] == null || at - Date.parse(points[i - 1]?.at ?? p.at) > 75000;
    return (move ? 'M' : 'L') + ((at - first) / duration * 300) + ' ' + (58 - value / (peak || 1) * 54);
  }).join(' ');
  return (
    <BumbleCDCard>
      <BumbleCDStack gap="xs">
        <BumbleCDGroup justify="space-between">
          <BumbleCDText size="sm" fw={600}>{label}</BumbleCDText>
          <BumbleCDText size="sm" fw={600}>{display(values.at(-1))}</BumbleCDText>
        </BumbleCDGroup>
        {values.filter(v => v != null).length > 1 ? (
          <>
            <svg className={styles.trend} viewBox="0 0 300 60" preserveAspectRatio="none" role="img"
              aria-label={label + ', peak ' + display(peak)}>
              <path d="M0 59 H300 M0 30 H300 M0 1 H300" stroke="currentColor" opacity=".14" />
              <path d={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </svg>
            <BumbleCDGroup justify="space-between" gap="xs">
              <BumbleCDText size="xs">{time(start.at)}</BumbleCDText>
              <BumbleCDText size="xs">Peak {display(peak)}</BumbleCDText>
              <BumbleCDText size="xs">{time(end.at)}</BumbleCDText>
            </BumbleCDGroup>
          </>
        ) : <BumbleCDText size="xs">Waiting for readings</BumbleCDText>}
      </BumbleCDStack>
    </BumbleCDCard>
  );
}

function Nodes({ nodes }: { nodes: NonNullable<z.infer<typeof monitoring>['nodes']> }) {
  return (
    <Section title="Nodes" hint="Free capacity accounts for Swarm reservations. Only active, ready nodes can accept work.">
      <BumbleCDSimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
        {nodes.map(n => {
          const active = n.state === 'ready' && n.availability === 'active';
          return (
            <BumbleCDCard key={n.name}>
              <BumbleCDStack gap="xs">
                <BumbleCDGroup justify="space-between">
                  <BumbleCDText fw={600} size="sm">{n.name}</BumbleCDText>
                  <StatusBadge state={n.state === 'ready' && !active ? n.availability : n.state} />
                </BumbleCDGroup>
                {n.memory == null && <BumbleCDText size="sm">Host readings unavailable</BumbleCDText>}
                <Detail label="CPU used" value={format(n.cpu, '%')} />
                <Detail label="Memory used" value={percent(n.memory, n.memory_total)} />
                <Detail label="Root disk used" value={percent(n.disk, n.disk_total)} />
                <Detail label="Free CPU" value={active ? format(Math.max(0, n.cpu_total - n.reserved_cpu), ' m') : '—'} />
                <Detail label="Free memory" value={active ? format(Math.max(0, n.capacity_memory - n.reserved_memory), ' MiB') : '—'} />
              </BumbleCDStack>
            </BumbleCDCard>
          );
        })}
      </BumbleCDSimpleGrid>
    </Section>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <BumbleCDGroup justify="space-between" gap="xs">
    <BumbleCDText size="sm">{label}</BumbleCDText><BumbleCDText size="sm" fw={500}>{value}</BumbleCDText>
  </BumbleCDGroup>;
}

export default function Monitoring({ bootstrap }: { bootstrap: Bootstrap }) {
  const id = bootstrap.id;
  const [window, setWindow] = useUrlFilter('window', '60');
  const path = (id ? 'services/' + id + '/' : '') + 'monitoring/?window=' + encodeURIComponent(window);
  const { data, loading, refreshing, error, reload } = useResource(path, monitoring);
  useRuntimeRefresh(!!data && !refreshing, reload);
  const latest = data?.history.at(-1);
  const nodes = data?.nodes ?? [];
  const replicas = data?.replicas ?? [];
  return (
    <BumbleCDStack gap="xl">
      <PageHeader title="Monitoring" eyebrow={data?.name ?? (id ? 'Service' : 'Infrastructure')}
        description={latest ? 'Last sample ' + new Date(latest.at).toLocaleString() + ' · every 30\u00a0seconds' : 'Resource usage and availability'}
        actions={<BumbleCDGroup gap="xs">
          <BumbleCDNativeSelect aria-label="History window" value={window} onChange={e => setWindow(e.currentTarget.value)}
            data={[{ value: '15', label: 'Last 15 minutes' }, { value: '60', label: 'Last hour' }, { value: '360', label: 'Last 6 hours' }]} />
          <BumbleCDButton variant="default" loading={refreshing} onClick={reload} leftSection={<RefreshCw size={15} />}>Refresh</BumbleCDButton>
        </BumbleCDGroup>} />
      {loading && <LoadingState />}
      {error && !data && <ErrorState description={errorDescription(error)} onRetry={reload} />}
      {error && data && <PartialNotice onRetry={reload}>Readings may be out of date.</PartialNotice>}
      {data && !latest && <EmptyState title="No readings yet" description={id
        ? 'A running service reports its first sample within a minute. Try a longer window for older readings.'
        : 'Check that the BumbleCD worker can reach the Swarm manager.'} />}
      {data && latest && <>
        {data.stale && <BumbleCDAlert color="yellow">These are historical readings. No recent sample is available.</BumbleCDAlert>}
        <StatusBand items={id ? [
          { label: 'Replicas', value: latest.running + ' / ' + latest.desired, hint: 'Running / desired' },
          { label: 'CPU', value: format(latest.cpu, ' m'), hint: '1,000 m = 1 core' },
          { label: 'Memory', value: format(latest.memory, ' MiB'), hint: 'All replicas' },
          { label: 'Requests', value: format(latest.requests, '/s'), hint: 'Through the edge' },
        ] : [
          { label: 'Nodes ready', value: nodes.filter(n => n.state === 'ready').length + ' / ' + nodes.length },
          { label: 'CPU', value: format(latest.cpu, '%'), hint: 'Across ready nodes' },
          { label: 'Memory', value: format(latest.memory, ' MiB'), hint: 'Across ready nodes' },
          { label: 'Replica starts', value: data.replacements, hint: 'Events in this window' },
        ]} />
        <Section title="Resource usage" hint="Network rates cover monitored BumbleCD containers. A dash indicates missing data.">
          <BumbleCDSimpleGrid cols={{ base: 1, sm: 2 }}>
            <History label="CPU" field="cpu" unit={id ? ' m' : '%'} points={data.history} />
            <History label="Memory" field="memory" unit=" MiB" points={data.history} />
            <History label="Received" field="rx_rate" unit=" B/s" points={data.history} />
            <History label="Sent" field="tx_rate" unit=" B/s" points={data.history} />
          </BumbleCDSimpleGrid>
        </Section>
        {id ? <>
          <Section title="HTTP traffic" hint="Across public routes on this service.">
            {data.history.some(p => p.requests != null) ? <BumbleCDSimpleGrid cols={{ base: 1, lg: 3 }}>
              <History label="Requests" field="requests" unit="/s" points={data.history} />
              <History label="Response time" field="latency" unit=" ms" points={data.history} />
              <History label="HTTP 5xx" field="errors" unit="%" points={data.history} />
            </BumbleCDSimpleGrid> : <BumbleCDText size="sm">No edge data. A routed domain and a metrics-enabled BumbleCD edge are required.</BumbleCDText>}
          </Section>
          <Section title="Replicas" hint="Missing readings can indicate a worker without pinned SSH access.">
            <BumbleCDSimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
              {replicas.map(r => <BumbleCDCard key={r.task}>
                <BumbleCDStack gap="xs">
                  <BumbleCDText size="sm" fw={600}>Replica {r.slot} · {r.task}</BumbleCDText>
                  <Detail label="CPU" value={format(r.cpu, ' m')} />
                  <Detail label="Memory" value={format(r.memory, ' MiB')} />
                  <Detail label="Received" value={rate(r.rx_rate)} />
                  <Detail label="Sent" value={rate(r.tx_rate)} />
                </BumbleCDStack>
              </BumbleCDCard>)}
            </BumbleCDSimpleGrid>
            {!replicas.length && <BumbleCDText size="sm">No running replicas in this sample.</BumbleCDText>}
          </Section>
        </> : <Nodes nodes={nodes} />}
      </>}
      {data && <Events events={data.events} cluster={!id} />}
    </BumbleCDStack>
  );
}
