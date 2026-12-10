import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  EmptyState, ErrorState, FormActions, LoadingState, PageHeader, ResourceRow, StatusBadge,
  WaggleAlert, WaggleButton, WaggleCard, WaggleGroup, WaggleModal, WaggleNativeSelect, WaggleStack,
  WaggleText, WaggleTextInput,
} from '@/ui';

const dataSchema = z.object({
  name: z.string(), supported: z.boolean(), interval: z.number(), next_run: z.string().nullable(),
  runs: z.array(z.object({
    id: z.number(), state: z.string(), label: z.string(), target: z.string(), error: z.string(),
    size: z.number(), created_at: z.string(), download: z.string().nullable(),
  })),
});
const targetSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'Use a fresh name with up to 32 lowercase letters, numbers, or underscores.');

export function Backups({ bootstrap }: { bootstrap: Bootstrap }) {
  const endpoint = 'services/' + bootstrap.id + '/backups/';
  const [revision, setRevision] = useState(0);
  const { data, error } = useResource(endpoint + '?refresh=' + revision, dataSchema);
  const [interval, setInterval] = useState<string>();
  const [source, setSource] = useState<number>();
  const [target, setTarget] = useState('');
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(body: unknown) {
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
      <PageHeader title="Database backups" subtitle={data?.name}
        actions={<WaggleButton component="a" href={'/apps/' + bootstrap.id + '/'} variant="default">Service overview</WaggleButton>} />
      {(problem || (error && data)) && <WaggleAlert color="red">{problem || error?.message}</WaggleAlert>}
      {status && <WaggleAlert color="green">{status}</WaggleAlert>}
      {!data && !error && <LoadingState label="Loading backups" rows={3} />}
      {error && !data && (
        <ErrorState title="Backups could not load" description={error.message}
          onRetry={() => setRevision((previous) => previous + 1)} />
      )}
      {data && !data.supported && <WaggleAlert>This database engine has no logical backup adapter.</WaggleAlert>}
      {data?.supported && (
        <>
          <WaggleCard withBorder>
            <WaggleStack>
              <WaggleText size="sm">Backups are stored on the Waggle manager.</WaggleText>
              <WaggleGroup align="end">
                <WaggleNativeSelect label="Backup schedule" value={interval ?? String(data.interval)}
                  onChange={(event) => setInterval(event.currentTarget.value)} data={[
                    { value: '0', label: 'Manual only' }, { value: '1', label: 'Hourly' },
                    { value: '24', label: 'Daily' }, { value: '168', label: 'Weekly' },
                  ]} />
                <WaggleButton variant="default" disabled={busy} onClick={() => void save({
                  action: 'schedule', interval: Number(interval ?? data.interval),
                })}>Save schedule</WaggleButton>
                <WaggleButton disabled={busy} onClick={() => void save({ action: 'backup' })}>Back up now</WaggleButton>
              </WaggleGroup>
              {data.next_run && <WaggleText size="sm">Next run {new Date(data.next_run).toLocaleString()}</WaggleText>}
            </WaggleStack>
          </WaggleCard>
          <PageHeader title="Recent operations" actions={
            <WaggleButton variant="default" onClick={() => setRevision((previous) => previous + 1)}>Refresh</WaggleButton>
          } />
          {data.runs.length === 0 && (
            <EmptyState title="No backup operations yet"
              description="Back up this database now or set a schedule to keep recent copies on the Waggle manager." />
          )}
          {data.runs.map((run) => (
            <ResourceRow key={run.id}
              title={(run.target ? 'Restore into ' + run.target : 'Backup') + ' #' + run.id}
              detail={new Date(run.created_at).toLocaleString()
                + (run.size > 0 ? ' · ' + run.size.toLocaleString() + ' bytes' : '')
                + (run.error ? ' · ' + run.error : '')}
              trailing={<WaggleGroup>
                <StatusBadge state={run.state} label={run.label} />
                {run.download && (
                  <>
                    <WaggleButton component="a" href={run.download} variant="default">Download</WaggleButton>
                    <WaggleButton variant="default" disabled={busy} onClick={() => {
                      setProblem('');
                      setTarget('');
                      setSource(run.id);
                    }}>Restore</WaggleButton>
                  </>
                )}
              </WaggleGroup>} />
          ))}
        </>
      )}
      <WaggleModal opened={source !== undefined} onClose={() => { if (!busy) setSource(undefined); }} title="Restore to a new database">
        <form onSubmit={(event) => {
          event.preventDefault();
          const parsed = targetSchema.safeParse(target.trim());
          if (parsed.success) void save({ action: 'restore', source, target: parsed.data });
          else setProblem(parsed.error.issues[0]?.message ?? 'Enter a valid name.');
        }}>
          <WaggleStack>
            <WaggleText size="sm">The original database stays in place. Verify the restored data before changing your application’s connection settings.</WaggleText>
            <WaggleTextInput label="New database name" required maxLength={32} value={target}
              error={source !== undefined && problem} onChange={(event) => setTarget(event.currentTarget.value)} />
            <FormActions>
              <WaggleButton type="submit" loading={busy}>Restore backup</WaggleButton>
            </FormActions>
          </WaggleStack>
        </form>
      </WaggleModal>
    </WaggleStack>
  );
}
