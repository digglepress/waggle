import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  EmptyState, ErrorState, FormActions, LoadingState, PageHeader, Section, StatusBadge,
  WaggleAlert, WaggleButton, WaggleCard, WaggleGroup, WaggleModal, WaggleNativeSelect,
  WaggleStack, WaggleText, WaggleTextInput,
} from '@/ui';

const dataSchema = z.object({
  name: z.string(), supported: z.boolean(), interval: z.number(), next_run: z.string().nullable(),
  runs: z.array(z.object({
    id: z.number(), state: z.string(), label: z.string(), target: z.string(), error: z.string(),
    size: z.number(), created_at: z.string(), download: z.string().nullable(),
  })),
});
const targetSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'Use up to 32 lowercase letters, numbers, or underscores, starting with a letter.');

export function Backups({ bootstrap }: { bootstrap: Bootstrap }) {
  const endpoint = 'services/' + bootstrap.id + '/backups/';
  const [revision, setRevision] = useState(0);
  const { data, error, refreshing } = useResource(endpoint + '?refresh=' + revision, dataSchema);
  const [interval, setInterval] = useState<string>();
  const [source, setSource] = useState<number>();
  const [target, setTarget] = useState('');
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(body: unknown) {
    if (busy) return;
    setProblem('');
    setStatus('');
    setBusy(true);
    try {
      const response = await request(endpoint, z.object({ message: z.string() }), undefined, { body, csrf: bootstrap.csrf });
      setStatus(response.message);
      setSource(undefined);
      setRevision((previous) => previous + 1);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not complete the backup operation.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader
        eyebrow="Database / Protection"
        title="Database backups"
        subtitle={data?.name}
        actions={<WaggleButton component="a" href={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</WaggleButton>}
        meta={refreshing ? <span className="wg-page-meta-item">Refreshing…</span> : undefined}
      />

      {(problem || (error && data)) && <WaggleAlert color="red">{problem || error?.message}</WaggleAlert>}
      {status && <WaggleAlert color="green">{status}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading backups" rows={3} />}
      {error && !data && (
        <ErrorState title="Backups could not load" description={error.message} onRetry={() => setRevision((previous) => previous + 1)} />
      )}
      {data && !data.supported && <WaggleAlert>This database engine has no logical backup adapter.</WaggleAlert>}

      {data?.supported && (
        <>
          <WaggleCard>
            <WaggleStack gap="sm">
              <WaggleGroup justify="space-between" align="center" wrap="wrap">
                <WaggleText size="sm" c="dimmed">Backups are stored on the Waggle manager volume.</WaggleText>
                {data.next_run && (
                  <span className="wg-badge wg-mono">
                    Next run: {new Date(data.next_run).toLocaleString()}
                  </span>
                )}
              </WaggleGroup>
              <WaggleGroup align="end" wrap="wrap">
                <WaggleNativeSelect
                  label="Backup schedule"
                  value={interval ?? String(data.interval)}
                  onChange={(event) => setInterval(event.currentTarget.value)}
                  data={[
                    { value: '0', label: 'Manual only' },
                    { value: '1', label: 'Hourly' },
                    { value: '24', label: 'Daily' },
                    { value: '168', label: 'Weekly' },
                  ]}
                />
                <WaggleButton
                  variant="default"
                  disabled={busy}
                  onClick={() => void save({ action: 'schedule', interval: Number(interval ?? data.interval) })}
                >
                  Save schedule
                </WaggleButton>
                <WaggleButton disabled={busy} loading={busy} onClick={() => void save({ action: 'backup' })}>
                  Back up now
                </WaggleButton>
              </WaggleGroup>
            </WaggleStack>
          </WaggleCard>

          <Section
            title="Backup ledger"
            actions={
              <WaggleButton
                variant="default"
                size="xs"
                leftSection={<RefreshCw size={13} strokeWidth={1.75} />}
                onClick={() => setRevision((previous) => previous + 1)}
              >
                Refresh
              </WaggleButton>
            }
          >
            {data.runs.length === 0 ? (
              <EmptyState
                title="No backup operations yet"
                description="Back up this database now or set a schedule to keep copies on the Waggle manager."
              />
            ) : (
              <div className="wg-table-wrap">
                <table className="wg-table">
                  <thead>
                    <tr>
                      <th scope="col">Operation</th>
                      <th scope="col">Created</th>
                      <th scope="col" className="wg-numeric">Size</th>
                      <th scope="col">State</th>
                      <th scope="col" className="wg-numeric"><span className="wg-visually-hidden">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.runs.map((run) => (
                      <tr key={run.id}>
                        <td>
                          <span className="wg-list-title">
                            {(run.target ? 'Restore into ' + run.target : 'Backup') + ' #' + run.id}
                          </span>
                          {run.error && <p className="wg-list-detail">{run.error}</p>}
                        </td>
                        <td className="wg-mono">{new Date(run.created_at).toLocaleString()}</td>
                        <td className="wg-numeric wg-mono">{run.size > 0 ? `${run.size.toLocaleString()} B` : '—'}</td>
                        <td><StatusBadge state={run.state} label={run.label} /></td>
                        <td className="wg-numeric">
                          {run.download && (
                            <WaggleGroup gap="xs" justify="flex-end">
                              <WaggleButton component="a" href={run.download} variant="default" size="xs">Download</WaggleButton>
                              <WaggleButton
                                variant="default"
                                size="xs"
                                disabled={busy}
                                onClick={() => {
                                  setProblem('');
                                  setTarget('');
                                  setSource(run.id);
                                }}
                              >
                                Restore
                              </WaggleButton>
                            </WaggleGroup>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}

      <WaggleModal
        opened={source !== undefined}
        onClose={() => { if (!busy) setSource(undefined); }}
        title={`Restore ${data?.name ?? 'database'} backup #${source ?? ''}`}
      >
        <form onSubmit={(event) => {
          event.preventDefault();
          const parsed = targetSchema.safeParse(target.trim());
          if (parsed.success) void save({ action: 'restore', source, target: parsed.data });
          else setProblem(parsed.error.issues[0]?.message ?? 'Enter a valid name.');
        }}>
          <WaggleStack gap="md">
            <div className="wg-confirm-copy">
              Restoring creates a separate database inside <strong>{data?.name}</strong> from backup <strong>#{source}</strong>.
              The live database and existing tables are untouched until you verify the restored database and switch connections.
            </div>
            <WaggleTextInput
              label="New database name"
              description="Lowercase letters, numbers, or underscores."
              required
              maxLength={32}
              value={target}
              error={source !== undefined && problem}
              onChange={(event) => setTarget(event.currentTarget.value)}
            />
            <FormActions>
              <WaggleButton type="submit" loading={busy} disabled={busy}>Restore backup</WaggleButton>
              <WaggleButton variant="default" onClick={() => setSource(undefined)} disabled={busy}>Cancel</WaggleButton>
            </FormActions>
          </WaggleStack>
        </form>
      </WaggleModal>
    </WaggleStack>
  );
}
