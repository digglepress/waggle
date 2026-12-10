import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ConsoleView, ErrorState, Fact, KeyValue, LoadingState, PageHeader,
  PhaseStepper, Section, StatusBadge, WaggleAlert, WaggleButton, WaggleCard, WaggleGroup,
  WaggleStack, WaggleText, WaggleTextInput, type PhaseStep,
} from '@/ui';

const schema = z.object({
  name: z.string(), address: z.string(), status: z.string(), role: z.string(), availability: z.string(),
  can_bootstrap: z.boolean(), is_local: z.boolean(), busy: z.boolean(), has_node: z.boolean(),
  memory_limit: z.number().nullable(), error: z.string(),
  steps: z.array(z.object({ name: z.string(), state: z.string() })),
});

function toPhaseState(state: string): PhaseStep['state'] {
  const s = state.toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'ready' || s === 'success') return 'done';
  if (s === 'running' || s === 'active' || s === 'in_progress') return 'active';
  if (s === 'failed' || s === 'error') return 'failed';
  return 'pending';
}

export function ServerDetail({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/servers/' + bootstrap.id + '/';
  const [version, setVersion] = useState(0);
  const { data, error, refreshing } = useResource('servers/' + bootstrap.id + '/?refresh=' + version, schema);
  const [output, setOutput] = useState('');
  const [remove, setRemove] = useState(false);
  const removeForm = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!data || (version > 0 && !data.busy)) return;
    setOutput('');
    const stream = new EventSource(base + 'log/');
    stream.onmessage = (event: MessageEvent<string>) => {
      const line = z.string().safeParse(JSON.parse(event.data));
      if (line.success) setOutput((previous) => (previous + line.data + '\n').slice(-65536));
    };
    stream.addEventListener('done', () => {
      stream.close();
      if (data.busy) setVersion((previous) => previous + 1);
    });
    return () => stream.close();
  }, [base, data, version]);

  function action(value: string, title: string) {
    return (
      <form method="post" action={base + 'action/'}>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
        <WaggleButton type="submit" name="action" value={value} variant="default">
          {title}
        </WaggleButton>
      </form>
    );
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow="Infrastructure / Server"
        title={data?.name ?? 'Server'}
        description={data?.address}
        actions={<WaggleButton component="a" href="/servers/" variant="default">All servers</WaggleButton>}
        meta={data && (
          <>
            <StatusBadge state={data.status} />
            <span className="wg-page-meta-item wg-mono">{data.role} · {data.availability}</span>
            {refreshing && <span className="wg-page-meta-item">Refreshing…</span>}
          </>
        )}
      />

      {(data?.error || (error && data)) && <WaggleAlert color="red">{data?.error || error?.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading server" rows={2} />}
      {error && !data && (
        <ErrorState
          title="This server could not load"
          description={error.message}
          onRetry={() => setVersion((previous) => previous + 1)}
        />
      )}

      {data && (
        <>
          <div className="wg-sidebar-grid">
            <Section title="Host details">
              <WaggleCard>
                <KeyValue columns={2}>
                  <Fact label="Hostname"><code>{data.address}</code></Fact>
                  <Fact label="Swarm role">{data.role}</Fact>
                  <Fact label="Availability"><StatusBadge state={data.availability} /></Fact>
                  <Fact label="Docker memory limit">
                    <span className="wg-mono">{data.memory_limit ? `${data.memory_limit} MiB` : 'Not limited'}</span>
                  </Fact>
                </KeyValue>
                <WaggleGroup>
                  {action('refresh', 'Refresh from Swarm')}
                  {data.can_bootstrap && !data.busy && action('bootstrap', 'Run bootstrap')}
                  {data.status === 'ready' && data.availability === 'active' && action('drain', 'Drain')}
                  {data.availability === 'drain' && action('activate', 'Activate')}
                </WaggleGroup>
                {bootstrap.superuser && data.has_node && (
                  <form method="post" action={base + 'memory/'} style={{ paddingTop: 12, borderTop: '1px solid var(--wg-border-subtle)' }}>
                    <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                    <WaggleGroup align="end">
                      <WaggleTextInput
                        name="limit"
                        label="Docker memory limit (MiB)"
                        type="number"
                        min={128}
                        defaultValue={data.memory_limit ?? undefined}
                      />
                      <WaggleButton type="submit" variant="default">Save limit</WaggleButton>
                    </WaggleGroup>
                  </form>
                )}
              </WaggleCard>
            </Section>

            {!data.is_local && !data.busy && (
              <Section title="Removal">
                <section className="wg-card wg-card--danger">
                  <h3 className="wg-card-title">Danger zone</h3>
                  <WaggleText size="sm" c="dimmed">
                    Removing {data.name} detaches it from Swarm membership and discards its bootstrap log.
                  </WaggleText>
                  <div>
                    <WaggleButton variant="default" color="red" onClick={() => setRemove(true)}>
                      Remove server
                    </WaggleButton>
                  </div>
                </section>
              </Section>
            )}
          </div>

          <Section title="Bootstrap pipeline" hint="SSH provisioning and Docker Swarm join output.">
            {data.steps.length > 0 && (
              <PhaseStepper
                label="Bootstrap steps"
                steps={data.steps.map((step) => ({
                  key: step.name,
                  label: step.name,
                  state: toPhaseState(step.state),
                }))}
              />
            )}
            <ConsoleView
              title="Bootstrap console"
              meta={data.busy ? 'streaming' : data.status}
              content={output}
              emptyText="No bootstrap output yet."
              label="Bootstrap log"
              size="tall"
              filterable
            />
          </Section>
        </>
      )}

      <form ref={removeForm} method="post" action={base + 'action/'} hidden>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
        <input type="hidden" name="action" value="remove" />
      </form>
      <ConfirmDialog
        opened={remove}
        onClose={() => setRemove(false)}
        onConfirm={() => removeForm.current?.submit()}
        title={`Remove ${data?.name ?? 'server'}?`}
        description={
          <span>
            Remove <strong>{data?.name ?? 'this server'}</strong> (<code>{data?.address ?? 'unknown address'}</code>) from the Swarm.
            Running workloads on its node will be rescheduled, and bootstrap history for this server will be permanently discarded.
          </span>
        }
        confirmLabel="Remove server"
      />
    </WaggleStack>
  );
}
