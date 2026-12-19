import { Link, useSearchParams } from 'react-router-dom';
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { integrationsPath } from '@/lib/routes';
import {
  EmptyState, ErrorState, FormActions, LoadingState, PageHeader, Section, StatusBadge,
  BumbleCDAlert, BumbleCDButton, BumbleCDCard, BumbleCDGroup, BumbleCDModal, BumbleCDNativeSelect,
  BumbleCDStack, BumbleCDText, BumbleCDTextInput,
} from '@/ui';

const dataSchema = z.object({
  name: z.string(), supported: z.boolean(), interval: z.number(), next_run: z.string().nullable(),
  scheduled: z.array(z.string()).default([]), storage_id: z.number().nullable(),
  storage_connections: z.array(z.object({ id: z.number(), name: z.string(), endpoint: z.string(), bucket: z.string(), region: z.string() })),
  runs: z.array(z.object({
    id: z.number(), state: z.string(), label: z.string(), target: z.string(), error: z.string(), destination: z.string(),
    size: z.number(), created_at: z.string(), download: z.string().nullable(),
  })),
});
const targetSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'Use up to 32 lowercase letters, numbers, or underscores, starting with a letter.');

export function Backups({ bootstrap }: { bootstrap: Bootstrap }) {
  const [params, setParams] = useSearchParams();
  const database = params.get('database') ?? '';
  return <DatabaseBackups key={database} bootstrap={bootstrap} database={database} select={name => setParams(name ? { database: name } : {})} />;
}

function DatabaseBackups({ bootstrap, database, select }: { bootstrap: Bootstrap; database: string; select: (name: string) => void }) {
  const [draft, setDraft] = useState(database);
  const endpoint = 'services/' + bootstrap.id + '/backups/';
  const [revision, setRevision] = useState(0);
  const { data, error, refreshing } = useResource(endpoint + '?database=' + encodeURIComponent(database) + '&refresh=' + revision, dataSchema);
  const [interval, setInterval] = useState<string>();
  const [storageId, setStorageId] = useState<string>();
  const [source, setSource] = useState<number>();
  const [target, setTarget] = useState('');
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(body: object) {
    if (busy) return;
    setProblem('');
    setStatus('');
    setBusy(true);
    try {
      const response = await request(endpoint, z.object({ message: z.string() }), undefined, { body: { ...body, database }, csrf: bootstrap.csrf });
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
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Database / Protection"
        title="Database backups"
        subtitle={[data?.name, database].filter(Boolean).join(' / ')}
        actions={
          <BumbleCDGroup>
            {bootstrap.integrationPermissions.includes('backups.view') && (
              <BumbleCDButton component={Link} to={integrationsPath + '#s3'} variant="default">S3 connections</BumbleCDButton>
            )}
            <BumbleCDButton component={Link} to={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</BumbleCDButton>
          </BumbleCDGroup>
        }
        meta={refreshing ? <span className="wg-page-meta-item">Refreshing…</span> : undefined}
      />

      {(problem || (error && data)) && <BumbleCDAlert color="red">{problem || error?.message}</BumbleCDAlert>}
      {data?.supported && <BumbleCDGroup align="end">
        <BumbleCDTextInput label="Logical database" description="Leave blank for the original database." value={draft} onChange={e => setDraft(e.currentTarget.value)} />
        <BumbleCDButton variant="default" onClick={() => select(draft.trim())}>View backups</BumbleCDButton>
        {data.scheduled.map(name => <BumbleCDButton key={name} variant="light" onClick={() => select(name)}>{name}</BumbleCDButton>)}
      </BumbleCDGroup>}
      {status && <BumbleCDAlert color="green">{status}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading backups" rows={3} />}
      {error && !data && (
        <ErrorState title="Backups could not load" description={error.message} onRetry={() => setRevision((previous) => previous + 1)} />
      )}
      {data && !data.supported && <BumbleCDAlert>This database engine has no logical backup adapter.</BumbleCDAlert>}

      {data?.supported && (
        <>
          <BumbleCDCard>
            <BumbleCDStack gap="sm">
              <BumbleCDGroup justify="space-between" align="center" wrap="wrap">
                <BumbleCDText size="sm">Choose an S3 destination for durable off-manager copies, or keep archives on the manager volume.</BumbleCDText>
                {data.next_run && (
                  <span className="wg-badge wg-mono">
                    Next run: {new Date(data.next_run).toLocaleString()}
                  </span>
                )}
              </BumbleCDGroup>
              <BumbleCDGroup align="end" wrap="wrap">
                <BumbleCDNativeSelect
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
                <BumbleCDNativeSelect
                  label="Backup destination"
                  value={storageId ?? String(data.storage_id ?? '')}
                  onChange={(event) => setStorageId(event.currentTarget.value)}
                  data={[
                    { value: '', label: 'Manager volume only' },
                    ...data.storage_connections.map((item) => ({
                      value: String(item.id), label: `${item.name} · ${item.bucket}`,
                    })),
                  ]}
                />
                <BumbleCDButton
                  variant="default"
                  disabled={busy}
                  onClick={() => void save({
                    action: 'schedule', interval: Number(interval ?? data.interval),
                    storage_id: Number(storageId ?? data.storage_id ?? 0),
                  })}
                >
                  Save schedule
                </BumbleCDButton>
                <BumbleCDButton disabled={busy} loading={busy} onClick={() => void save({ action: 'backup' })}>
                  Back up now
                </BumbleCDButton>
              </BumbleCDGroup>
            </BumbleCDStack>
          </BumbleCDCard>

          <Section
            title="Backup ledger"
            actions={
              <BumbleCDButton
                variant="default"
                size="xs"
                leftSection={<RefreshCw size={13} strokeWidth={1.75} />}
                onClick={() => setRevision((previous) => previous + 1)}
              >
                Refresh
              </BumbleCDButton>
            }
          >
            {data.runs.length === 0 ? (
              <EmptyState
                title="No backup operations yet"
                description="Back up this database now or set a schedule to keep copies on the BumbleCD manager."
              />
            ) : (
              <div className="wg-table-wrap">
                <table className="wg-table">
                  <thead>
                    <tr>
                      <th scope="col">Operation</th>
                      <th scope="col">Created</th>
                      <th scope="col">Destination</th>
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
                        <td>{run.destination}</td>
                        <td className="wg-numeric wg-mono">{run.size > 0 ? `${run.size.toLocaleString()} B` : '—'}</td>
                        <td><StatusBadge state={run.state} label={run.label} /></td>
                        <td className="wg-numeric">
                          {run.download && (
                            <BumbleCDGroup gap="xs" justify="flex-end">
                              <BumbleCDButton component="a" href={run.download} variant="default" size="xs">Download</BumbleCDButton>
                              <BumbleCDButton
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
                              </BumbleCDButton>
                            </BumbleCDGroup>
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

      <BumbleCDModal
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
          <BumbleCDStack gap="md">
            <div className="wg-confirm-copy">
              Restoring creates a separate database inside <strong>{data?.name}</strong> from backup <strong>#{source}</strong>.
              The live database and existing tables are untouched until you verify the restored database and switch connections.
            </div>
            <BumbleCDTextInput
              label="New database name"
              description="Lowercase letters, numbers, or underscores."
              required
              maxLength={32}
              value={target}
              error={source !== undefined && problem}
              onChange={(event) => setTarget(event.currentTarget.value)}
            />
            <FormActions>
              <BumbleCDButton type="submit" loading={busy} disabled={busy}>Restore backup</BumbleCDButton>
              <BumbleCDButton variant="default" onClick={() => setSource(undefined)} disabled={busy}>Cancel</BumbleCDButton>
            </FormActions>
          </BumbleCDStack>
        </form>
      </BumbleCDModal>
    </BumbleCDStack>
  );
}
