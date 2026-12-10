import { useState } from 'react';
import { Folder, FileText, Trash2 } from 'lucide-react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConsoleView, EmptyState, ErrorState, LoadingState, PageHeader, ResourceRow, WaggleAlert,
  WaggleButton, WaggleCard, WaggleGroup, WaggleNativeSelect, WaggleStack, WaggleTextInput,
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
  const { data, error, reload } = useResource(path, access);
  const [selected, setSelected] = useState('');
  const [value, setValue] = useState(files ? '/' : '');
  const [output, setOutput] = useState('');
  const [listingData, setListing] = useState<z.infer<typeof listing>>();
  const [previewData, setPreview] = useState<z.infer<typeof preview>>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const task = selected || data?.replicas[0]?.id || '';

  async function submit(input = value, browseAction = 'list') {
    if (busy) return;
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
        const text = '$ ' + input + '\n' + reply.output + '\n[exit ' + reply.exit_code
          + (reply.truncated ? ' · output truncated' : '') + ']\n';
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
      <PageHeader
        eyebrow="Service / Container"
        title={files ? 'Container files' : 'Terminal'}
        subtitle={data?.name}
        actions={<WaggleButton component="a" href={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</WaggleButton>}
      />

      {(problem || data?.error) && <WaggleAlert color="red">{problem || data?.error}</WaggleAlert>}
      {error && (
        <ErrorState title="Container access could not load" description={error.message} onRetry={reload} />
      )}
      {!data && !error && <LoadingState label="Loading replicas" rows={2} />}

      {data && data.replicas.length === 0 && (
        <EmptyState
          title="No running replicas"
          description={files
            ? 'Files can be browsed once this service has a running replica.'
            : 'A terminal opens once this service has a running replica.'}
        />
      )}

      {!!data?.replicas.length && (
        <WaggleStack gap="md">
          <WaggleCard>
            <WaggleStack gap="sm">
              <WaggleNativeSelect
                label="Replica"
                value={task}
                disabled={busy}
                data={data.replicas.map((replica) => ({
                  value: replica.id,
                  label: replica.node + ' · ' + replica.id.slice(0, 12),
                }))}
                onChange={(event) => {
                  setSelected(event.currentTarget.value);
                  setListing(undefined);
                  setPreview(undefined);
                  setOutput('');
                }}
              />

              <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
                <WaggleStack gap="sm">
                  <WaggleTextInput
                    label={files ? 'Container path' : 'Command'}
                    value={value}
                    maxLength={files ? 1024 : 4096}
                    onChange={(event) => setValue(event.currentTarget.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <WaggleGroup>
                    <WaggleButton type="submit" loading={busy} disabled={busy}>
                      {files ? 'Browse' : 'Run command'}
                    </WaggleButton>
                    {listingData && listingData.path !== '/' && (
                      <WaggleButton variant="default" disabled={busy} onClick={() => void submit(listingData.parent)}>
                        Parent folder
                      </WaggleButton>
                    )}
                  </WaggleGroup>
                </WaggleStack>
              </form>
            </WaggleStack>
          </WaggleCard>

          {!files && (
            <ConsoleView
              title="Command output"
              meta={task ? `task ${task.slice(0, 12)}` : undefined}
              content={output}
              emptyText="Enter a command above to run it inside the selected replica."
              label="Terminal output"
              size="tall"
              wrap={false}
              actions={
                <button
                  type="button"
                  className="wg-console-btn"
                  disabled={busy || !output}
                  onClick={() => setOutput('')}
                >
                  <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>Clear output</span>
                </button>
              }
            />
          )}

          {listingData?.truncated && (
            <WaggleAlert color="yellow">This directory listing was truncated at the maximum entry limit.</WaggleAlert>
          )}

          {listingData && listingData.entries.length > 0 && (
            <div className="wg-rows-panel">
              {listingData.entries.map((entry) => (
                <ResourceRow
                  key={entry.path}
                  title={entry.name}
                  monoTitle
                  detail={entry.kind}
                  trailing={['directory', 'file'].includes(entry.kind) ? (
                    <WaggleButton
                      variant="default"
                      size="xs"
                      disabled={busy}
                      leftSection={entry.kind === 'directory'
                        ? <Folder size={13} strokeWidth={1.75} />
                        : <FileText size={13} strokeWidth={1.75} />}
                      onClick={() => void submit(entry.path, entry.kind === 'file' ? 'preview' : 'list')}
                    >
                      {entry.kind === 'file' ? 'Preview' : 'Open'}
                    </WaggleButton>
                  ) : undefined}
                />
              ))}
            </div>
          )}

          {previewData && (
            <ConsoleView
              title={previewData.path}
              meta={previewData.binary ? 'binary file' : previewData.truncated ? 'preview truncated' : 'utf-8'}
              content={previewData.binary ? 'Binary file — preview unavailable.' : previewData.text}
              emptyText="Empty file."
              label={`Preview of ${previewData.path}`}
              size="compact"
              wrap={false}
            />
          )}
        </WaggleStack>
      )}
    </WaggleStack>
  );
}
