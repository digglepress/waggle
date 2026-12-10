import { useEffect, useState } from 'react';
import { z } from 'zod';

import { useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, WaggleAlert, WaggleBadge, WaggleButton, WaggleCard, WaggleGroup,
  WaggleModal, WaggleScrollArea, WaggleStack, WaggleText, WaggleTextInput,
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
      {(error || data?.error) && <WaggleAlert color="red">{error || data?.error}</WaggleAlert>}
      {data && (
        <>
          <WaggleCard withBorder>
            <WaggleStack>
              <WaggleGroup>
                <WaggleBadge>{data.status}</WaggleBadge>
                <WaggleText size="sm">{data.role} · {data.availability}</WaggleText>
              </WaggleGroup>
              <WaggleGroup>
                {action('refresh', 'Refresh from Swarm')}
                {data.can_bootstrap && !data.busy && action('bootstrap', 'Run bootstrap')}
                {data.status === 'ready' && data.availability === 'active' && action('drain', 'Drain')}
                {data.availability === 'drain' && action('activate', 'Activate')}
                {!data.is_local && !data.busy && <WaggleButton variant="default" onClick={() => setRemove(true)}>Remove server</WaggleButton>}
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
                <WaggleGroup key={step.name} justify="space-between">
                  <WaggleText size="sm">{step.name}</WaggleText><WaggleBadge>{step.state}</WaggleBadge>
                </WaggleGroup>
              ))}
              <WaggleScrollArea.Autosize mah={480}>
                <WaggleText component="pre" ff="monospace" size="sm">{output || 'No bootstrap output yet.'}</WaggleText>
              </WaggleScrollArea.Autosize>
            </WaggleStack>
          </WaggleCard>
        </>
      )}
      <WaggleModal opened={remove} onClose={() => setRemove(false)} title="Remove server from Swarm?">
        {action('remove', 'Remove server', true)}
      </WaggleModal>
    </WaggleStack>
  );
}
