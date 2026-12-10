import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, WaggleAlert, WaggleButton, WaggleCard, WaggleGroup, WaggleNativeSelect,
  WaggleScrollArea, WaggleSkeleton, WaggleStack, WaggleText, WaggleTextInput,
} from '@/ui';

const access = z.object({
  name: z.string(), error: z.string(),
  replicas: z.array(z.object({ id: z.string(), node: z.string() })),
});
const result = z.object({ output: z.string(), truncated: z.boolean(), exit_code: z.number() });
const paths = z.object({ path: z.string(), parent: z.string(), truncated: z.boolean() });
const listing = paths.extend({
  entries: z.array(z.object({ kind: z.string(), name: z.string(), path: z.string() })),
});
const preview = paths.extend({ text: z.string(), binary: z.boolean() });
const taskInput = z.string().min(1, 'Select a running replica.').max(64);
const pathInput = z.string().startsWith('/', 'Enter an absolute container path.').max(1024);
const commandInput = z.string().trim().min(1, 'Enter a command.').max(4096);

export function ContainerAccess({ bootstrap }: { bootstrap: Bootstrap }) {
  const files = bootstrap.screen === 'files';
  const path = 'services/' + bootstrap.id + '/' + bootstrap.screen + '/';
  const { data, error } = useResource(path, access);
  const [selected, setSelected] = useState('');
  const [value, setValue] = useState(files ? '/' : '');
  const [output, setOutput] = useState('');
  const [listingData, setListing] = useState<z.infer<typeof listing>>();
  const [previewData, setPreview] = useState<z.infer<typeof preview>>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const task = selected || data?.replicas[0]?.id || '';

  async function submit(input = value, browseAction = 'list') {
    const validatedTask = taskInput.safeParse(task);
    const validatedInput = (files ? pathInput : commandInput).safeParse(input);
    const issue = validatedTask.error?.issues[0] ?? validatedInput.error?.issues[0];
    if (issue) {
      setProblem(issue.message);
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      if (!files) {
        const reply = await request(path, result, undefined, { body: { task, command: input }, csrf: bootstrap.csrf });
        const text = '$ ' + input + '\n' + reply.output + '\nExit code ' + reply.exit_code
          + (reply.truncated ? ' · output truncated' : '') + '\n';
        setOutput((previous) => (previous + text).slice(-65536));
        setValue('');
      } else {
        const body = { task, action: browseAction, path: input };
        if (browseAction === 'preview') {
          setPreview(await request(path, preview, undefined, { body, csrf: bootstrap.csrf }));
        } else {
          const next = await request(path, listing, undefined, { body, csrf: bootstrap.csrf });
          setListing(next);
          setPreview(undefined);
          setValue(next.path);
        }
      }
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Container access failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader title={files ? 'Container files' : 'Terminal'} subtitle={data?.name}
        actions={<WaggleButton component="a" href={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</WaggleButton>} />
      {(problem || error || data?.error) && <WaggleAlert color="red">{problem || error || data?.error}</WaggleAlert>}
      {!data && !error && <WaggleSkeleton height={120} />}
      {data?.replicas.length === 0 && <WaggleText>No running replicas are available.</WaggleText>}
      {!!data?.replicas.length && (
        <WaggleCard withBorder>
          <WaggleStack>
            <WaggleNativeSelect label="Replica" value={task} disabled={busy} data={
              data.replicas.map((replica) => ({ value: replica.id, label: replica.node + ' · ' + replica.id.slice(0, 12) }))
            } onChange={(event) => {
              setSelected(event.currentTarget.value);
              setListing(undefined);
              setPreview(undefined);
              setOutput('');
            }} />
            {!files && (
              <WaggleScrollArea.Autosize mah={480}>
                <WaggleText component="pre" ff="monospace" size="sm" aria-label="Terminal output">{output || 'Enter a command below.'}</WaggleText>
              </WaggleScrollArea.Autosize>
            )}
            <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
              <WaggleStack>
                <WaggleTextInput label={files ? 'Container path' : 'Command'} value={value}
                  maxLength={files ? 1024 : 4096} onChange={(event) => setValue(event.currentTarget.value)} />
                <WaggleGroup>
                  <WaggleButton type="submit" loading={busy}>{files ? 'Browse' : 'Run command'}</WaggleButton>
                  {!files && <WaggleButton variant="default" disabled={busy} onClick={() => setOutput('')}>Clear output</WaggleButton>}
                  {listingData && listingData.path !== '/' && (
                    <WaggleButton variant="default" disabled={busy} onClick={() => void submit(listingData.parent)}>Parent folder</WaggleButton>
                  )}
                </WaggleGroup>
              </WaggleStack>
            </form>
            {listingData?.truncated && <WaggleAlert color="yellow">This directory listing was truncated.</WaggleAlert>}
            {listingData?.entries.map((entry) => (
              <WaggleGroup key={entry.path} justify="space-between">
                <WaggleText size="sm">{entry.name}</WaggleText>
                {['directory', 'file'].includes(entry.kind) && (
                  <WaggleButton variant="default" disabled={busy} onClick={() => void submit(entry.path, entry.kind === 'file' ? 'preview' : 'list')}>
                    {entry.kind === 'file' ? 'Preview' : 'Open'}
                  </WaggleButton>
                )}
              </WaggleGroup>
            ))}
            {previewData && (
              <WaggleStack>
                <WaggleText fw={650}>{previewData.path}</WaggleText>
                <WaggleScrollArea.Autosize mah={380}>
                  <WaggleText component="pre" ff="monospace" size="sm">{previewData.binary ? 'Binary file' : previewData.text}</WaggleText>
                </WaggleScrollArea.Autosize>
                {previewData.truncated && <WaggleText size="sm">Preview truncated.</WaggleText>}
              </WaggleStack>
            )}
          </WaggleStack>
        </WaggleCard>
      )}
    </WaggleStack>
  );
}
