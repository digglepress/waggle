import { Link } from 'react-router-dom';
import { useState } from 'react';
import { ArrowUp, FileText, Folder, Play, Trash2 } from 'lucide-react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConsoleView, EmptyState, ErrorState, LoadingState, PageHeader, ResourceRow, BumbleCDAlert,
  BumbleCDButton, BumbleCDCard, BumbleCDGroup, BumbleCDNativeSelect, BumbleCDStack, BumbleCDTextInput,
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

  const replicaSelect = data && (
    <BumbleCDNativeSelect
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
  );

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Service / Container"
        title={files ? 'Container files' : 'Terminal'}
        subtitle={data?.name}
        actions={<BumbleCDButton component={Link} to={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</BumbleCDButton>}
      />

      {(problem || data?.error) && <BumbleCDAlert color="red">{problem || data?.error}</BumbleCDAlert>}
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

      {!!data?.replicas.length && !files && (
        <BumbleCDStack gap="md">
          <BumbleCDCard>
            <div className="wg-replica-select">{replicaSelect}</div>
          </BumbleCDCard>

          <ConsoleView
            title="Interactive shell"
            meta={task ? `task ${task.slice(0, 12)}` : undefined}
            content={output}
            emptyText="Run a command below to execute it inside the selected replica."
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
            footer={
              <form className="wg-terminal-prompt" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
                <span className="wg-terminal-sigil" aria-hidden="true">$</span>
                <input
                  type="text"
                  className="wg-terminal-input"
                  aria-label="Command"
                  placeholder="Enter command (e.g. ls -la /app)…"
                  value={value}
                  maxLength={4096}
                  onChange={(event) => setValue(event.currentTarget.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <BumbleCDButton
                  type="submit"
                  size="xs"
                  loading={busy}
                  disabled={busy}
                  leftSection={<Play size={12} strokeWidth={1.75} />}
                >
                  Run command
                </BumbleCDButton>
              </form>
            }
          />
        </BumbleCDStack>
      )}

      {!!data?.replicas.length && files && (
        <BumbleCDStack gap="md">
          <BumbleCDCard>
            <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
              <BumbleCDGroup align="end" wrap="wrap">
                <div className="wg-terminal-replica">{replicaSelect}</div>
                <div className="wg-terminal-path">
                  <BumbleCDTextInput
                    label="Container path"
                    value={value}
                    maxLength={1024}
                    onChange={(event) => setValue(event.currentTarget.value)}
                    autoComplete="off"
                    spellCheck={false}
                    styles={{ input: { fontFamily: 'var(--wg-font-mono)', fontSize: '12px' } }}
                  />
                </div>
                <BumbleCDButton type="submit" loading={busy} disabled={busy}>Browse</BumbleCDButton>
                {listingData && listingData.path !== '/' && (
                  <BumbleCDButton
                    variant="default"
                    disabled={busy}
                    leftSection={<ArrowUp size={14} strokeWidth={1.75} />}
                    onClick={() => void submit(listingData.parent)}
                  >
                    Parent folder
                  </BumbleCDButton>
                )}
              </BumbleCDGroup>
            </form>
          </BumbleCDCard>

          {listingData?.truncated && (
            <BumbleCDAlert color="yellow">This directory listing was truncated at the maximum entry limit.</BumbleCDAlert>
          )}

          <div className="wg-explorer-grid">
            <div>
              {!listingData ? (
                <EmptyState
                  icon={<Folder size={20} strokeWidth={1.75} />}
                  title="Browse directory"
                  description="Click Browse to list files and folders in the container."
                />
              ) : listingData.entries.length === 0 ? (
                <EmptyState
                  icon={<Folder size={20} strokeWidth={1.75} />}
                  title="Empty directory"
                  description={`No entries in ${listingData.path}.`}
                />
              ) : (
                <div className="wg-rows-panel">
                  {listingData.entries.map((entry) => (
                    <ResourceRow
                      key={entry.path}
                      title={entry.name}
                      monoTitle
                      detail={entry.kind}
                      trailing={['directory', 'file'].includes(entry.kind) ? (
                        <BumbleCDButton
                          variant="default"
                          size="xs"
                          disabled={busy}
                          leftSection={entry.kind === 'directory'
                            ? <Folder size={13} strokeWidth={1.75} />
                            : <FileText size={13} strokeWidth={1.75} />}
                          onClick={() => void submit(entry.path, entry.kind === 'file' ? 'preview' : 'list')}
                        >
                          {entry.kind === 'file' ? 'Preview' : 'Open'}
                        </BumbleCDButton>
                      ) : undefined}
                    />
                  ))}
                </div>
              )}
            </div>

            <div>
              {previewData ? (
                <ConsoleView
                  title={previewData.path}
                  meta={previewData.binary ? 'binary file' : previewData.truncated ? 'preview truncated' : 'utf-8'}
                  content={previewData.binary ? 'Binary file — preview unavailable.' : previewData.text}
                  emptyText="Empty file."
                  label={`Preview of ${previewData.path}`}
                  size="tall"
                  wrap={false}
                  filterable
                />
              ) : (
                <EmptyState
                  icon={<FileText size={20} strokeWidth={1.75} />}
                  title="File inspector"
                  description="Select Preview on any file in the directory tree to inspect its contents."
                />
              )}
            </div>
          </div>
        </BumbleCDStack>
      )}
    </BumbleCDStack>
  );
}
