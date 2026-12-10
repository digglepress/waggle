import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, Fact, KeyValue, LoadingState, PageHeader, ResourceRow, StatusBadge,
  WaggleAlert, WaggleButton, WaggleCard, WaggleGroup, WaggleScrollArea, WaggleStack, WaggleText,
  WaggleTextInput,
} from '@/ui';

const schema = z.object({
  name: z.string(), address: z.string(), status: z.string(), role: z.string(), availability: z.string(),
  can_bootstrap: z.boolean(), is_local: z.boolean(), busy: z.boolean(), has_node: z.boolean(),
  memory_limit: z.number().nullable(), error: z.string(),
  steps: z.array(z.object({ name: z.string(), state: z.string() })),
});

export function ServerDetail({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = '/servers/' + bootstrap.id + '/';
  const [version, setVersion] = useState(0);
  const { data, error } = useResource('servers/' + bootstrap.id + '/?refresh=' + version, schema);
  const [output, setOutput] = useState('');
  const [remove, setRemove] = useState(false);
  const removeForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!data || version > 0 && !data.busy) return;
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

  function action(value: string, title: string, danger = false) {
    return (
      <form method="post" action={base + 'action/'}>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
        <WaggleButton type="submit" name="action" value={value} variant={danger ? 'filled' : 'default'}
          color={danger ? 'red' : undefined}>{title}</WaggleButton>
      </form>
    );
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader title={data?.name ?? 'Server'} subtitle={data?.address}
        actions={<WaggleButton component="a" href="/servers/" variant="default">Servers</WaggleButton>} />
      {(data?.error || (error && data)) && <WaggleAlert color="red">{data?.error || error?.message}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading server" rows={2} />}
      {error && !data && (
        <ErrorState title="This server could not load" description={error.message}
          onRetry={() => setVersion((previous) => previous + 1)} />
      )}
      {data && (
        <>
          <WaggleCard withBorder>
            <WaggleStack>
              <WaggleGroup justify="space-between">
                <WaggleGroup>
                  <StatusBadge state={data.status} />
                  <WaggleText size="sm">{data.role} · {data.availability}</WaggleText>
                </WaggleGroup>
              </WaggleGroup>
              <KeyValue columns={2}>
                <Fact label="Hostname">{data.address}</Fact>
                <Fact label="Swarm role">{data.role}</Fact>
                <Fact label="Availability">{data.availability}</Fact>
                <Fact label="Docker memory limit">
                  {data.memory_limit ? `${data.memory_limit} MiB` : 'Not limited'}
                </Fact>
              </KeyValue>
              <WaggleGroup>
                {action('refresh', 'Refresh from Swarm')}
                {data.can_bootstrap && !data.busy && action('bootstrap', 'Run bootstrap')}
                {data.status === 'ready' && data.availability === 'active' && action('drain', 'Drain')}
                {data.availability === 'drain' && action('activate', 'Activate')}
                {!data.is_local && !data.busy && (
                  <WaggleButton variant="default" onClick={() => setRemove(true)}>Remove server</WaggleButton>
                )}
              </WaggleGroup>
              {bootstrap.superuser && data.has_node && (
                <form method="post" action={base + 'memory/'}>
                  <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
                  <WaggleGroup align="end">
                    <WaggleTextInput name="limit" label="Docker memory limit (MiB)" type="number" min={128}
                      defaultValue={data.memory_limit ?? undefined} />
                    <WaggleButton type="submit" variant="default">Save limit</WaggleButton>
                  </WaggleGroup>
                </form>
              )}
            </WaggleStack>
          </WaggleCard>
          <WaggleCard withBorder>
            <WaggleStack>
              <WaggleText fw={650}>Bootstrap progress</WaggleText>
              {data.steps.map((step) => (
                <ResourceRow key={step.name} title={step.name}
                  trailing={<StatusBadge state={step.state} />} />
              ))}
              <WaggleScrollArea.Autosize mah={480}>
                <WaggleText component="pre" ff="monospace" size="sm">{output || 'No bootstrap output yet.'}</WaggleText>
              </WaggleScrollArea.Autosize>
            </WaggleStack>
          </WaggleCard>
        </>
      )}
      <form ref={removeForm} method="post" action={base + 'action/'} hidden>
        <input type="hidden" name="csrfmiddlewaretoken" value={bootstrap.csrf} />
        <input type="hidden" name="action" value="remove" />
      </form>
      <ConfirmDialog opened={remove} onClose={() => setRemove(false)}
        onConfirm={() => removeForm.current?.submit()}
        title="Remove server from Swarm?"
        description={<>Remove <strong>{data?.name ?? 'this server'}</strong> ({data?.address ?? 'unknown address'}) from the Swarm. Running workloads on its nodes will be rescheduled, and bootstrap history for this server will be discarded.</>}
        confirmLabel="Remove server" />
    </WaggleStack>
  );
}
