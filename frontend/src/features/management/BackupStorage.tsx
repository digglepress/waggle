import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { z } from 'zod';

import { request, useResource } from '@/lib/api/client';
import { useUnsavedChanges } from '@/lib/hooks';
import { integrationsPath } from '@/lib/routes';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ConfirmDialog, ErrorState, FormActions, FormFieldGrid, FormSection, LoadingState, PageHeader,
  ResourceRow, Section, StatusBadge, BumbleCDAlert, BumbleCDButton, BumbleCDCheckbox, BumbleCDGroup,
  BumbleCDPasswordInput, BumbleCDStack, BumbleCDTextInput,
} from '@/ui';

const connection = z.object({
  id: z.number(), name: z.string(), endpoint: z.string(), bucket: z.string(), region: z.string(),
  prefix: z.string(), access_key_id: z.string(), path_style: z.boolean(), configured: z.boolean(),
});
const connections = z.array(connection);
const storageList = integrationsPath + '#s3';
const saved = z.object({ message: z.string().optional(), id: z.number().optional() });

export function StorageConnections({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, reload } = useResource('backup-storage/', connections);
  const canEdit = bootstrap.integrationPermissions.includes('integrations.change');

  return (
    <Section
      id="s3"
      title="S3 connections"
      hint="Store database backups in Amazon S3 or an S3-compatible bucket."
      actions={bootstrap.integrationPermissions.includes('integrations.add') && (
        <BumbleCDButton component={Link} to="/apps/backup-storage/new/">Add S3 connection</BumbleCDButton>
      )}
    >
      {error && data && <BumbleCDAlert color="red">{error.message}</BumbleCDAlert>}
      {!data && !error && <LoadingState label="Loading S3 connections" rows={2} />}
      {error && !data && <ErrorState title="S3 connections could not load" description={error.message} onRetry={reload} />}
      {data && (
        <div className="wg-rows-panel">
          {data.length === 0 && <ResourceRow title="No S3 connections configured" />}
          {data.map((item) => {
            const href = '/apps/backup-storage/' + item.id + '/edit/';
            return (
              <ResourceRow
                key={item.id}
                href={canEdit ? href : undefined}
                title={item.name}
                detail={`${item.endpoint || 'Amazon S3'} · ${item.bucket}${item.prefix ? '/' + item.prefix : ''}`}
                trailing={
                  <BumbleCDGroup gap="xs">
                    <StatusBadge state={item.configured ? 'ready' : 'pending'} label={item.configured ? 'Configured' : 'Incomplete'} />
                    {canEdit && <BumbleCDButton component={Link} to={href} variant="default" size="xs">Edit</BumbleCDButton>}
                  </BumbleCDGroup>
                }
              />
            );
          })}
        </div>
      )}
    </Section>
  );
}

export function BackupStorage({ bootstrap }: { bootstrap: Bootstrap }) {
  return bootstrap.screen === 'editBackupStorage'
    ? <EditStorage bootstrap={bootstrap} />
    : <StorageForm bootstrap={bootstrap} />;
}

function EditStorage({ bootstrap }: { bootstrap: Bootstrap }) {
  const { data, error, reload } = useResource('backup-storage/' + bootstrap.id + '/', connection);
  if (error) return <ErrorState title="S3 connection could not load" description={error.message} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading S3 connection" rows={3} />;
  return <StorageForm bootstrap={bootstrap} initial={data} />;
}

function StorageForm({ bootstrap, initial }: { bootstrap: Bootstrap; initial?: z.infer<typeof connection> }) {
  const navigate = useNavigate();
  const editing = !!initial;
  const endpoint = initial ? 'backup-storage/' + initial.id + '/' : 'backup-storage/';
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  useUnsavedChanges(dirty && !busy);

  async function save(form: HTMLFormElement) {
    if (busy) return;
    const values = Object.fromEntries(new FormData(form));
    const parsed = connection.omit({ id: true, configured: true }).extend({
      secret_access_key: z.string().max(4096),
    }).safeParse({
      ...values,
      endpoint: String(values.endpoint ?? ''),
      path_style: values.path_style === 'on',
    });
    if (!parsed.success || (!editing && !parsed.data.secret_access_key)) {
      setProblem('Enter a name, bucket, access key, and secret access key.');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      await request(endpoint, saved, undefined, { body: parsed.data, csrf: bootstrap.csrf });
      setDirty(false);
      void navigate(storageList);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not save the S3 connection.');
      setBusy(false);
    }
  }

  async function remove() {
    if (!editing || busy) return;
    setBusy(true);
    setProblem('');
    try {
      await request(endpoint, saved, undefined, { body: { action: 'delete' }, csrf: bootstrap.csrf });
      setDirty(false);
      void navigate(storageList);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : 'Could not remove the S3 connection.');
      setBusy(false);
      setRemoveOpen(false);
    }
  }

  return (
    <BumbleCDStack gap="lg">
      <PageHeader
        eyebrow="Operate / Backups"
        title={editing ? 'Edit S3 connection' : 'Add S3 connection'}
        description="BumbleCD encrypts your secret access key and hides it after saving."
        actions={<BumbleCDButton component={Link} to={storageList} variant="default">Integrations</BumbleCDButton>}
      />
      {problem && <BumbleCDAlert color="red">{problem}</BumbleCDAlert>}
      <FormSection title="S3 connection" description="Use a bucket dedicated to BumbleCD backups when possible.">
        <form
          className="wg-form wg-form-wide"
          onChange={() => setDirty(true)}
          onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}
        >
          <FormFieldGrid>
            <BumbleCDTextInput name="name" label="Name" description="Label in the backup destination list." required defaultValue={initial?.name} placeholder="Production backups" />
            <BumbleCDTextInput name="bucket" label="Bucket" description="Bucket that receives backup archives." required defaultValue={initial?.bucket} placeholder="bumblecd-backups" />
            <BumbleCDTextInput name="prefix" label="Object key prefix" description="Folder for archives within the bucket." defaultValue={initial?.prefix} placeholder="database-backups" />
            <BumbleCDTextInput name="endpoint" label="S3 endpoint" description="Leave blank for Amazon S3." defaultValue={initial?.endpoint} placeholder="https://s3.example.com" />
            <BumbleCDTextInput name="region" label="Region" description="S3 region used to sign requests." required defaultValue={initial?.region || 'us-east-1'} placeholder="us-east-1" />
            <BumbleCDCheckbox name="path_style" label="Use path-style addressing" mt="auto" defaultChecked={initial?.path_style} description="Include the bucket name in the URL path." />
            <BumbleCDTextInput name="access_key_id" label="Access key ID" description="Needs read and write access to the bucket." required defaultValue={initial?.access_key_id} placeholder="AKIA…" />
            <BumbleCDPasswordInput name="secret_access_key" label="Secret access key" required={!editing} description={editing ? 'Leave blank to keep the current secret.' : 'Encrypted and hidden after saving.'} autoComplete="new-password" placeholder="Secret access key" />
          </FormFieldGrid>
          <FormActions>
            <BumbleCDButton type="submit" loading={busy} disabled={busy}>{editing ? 'Save connection' : 'Add connection'}</BumbleCDButton>
            {editing && bootstrap.integrationPermissions.includes('integrations.delete') && <BumbleCDButton variant="default" color="red" onClick={() => setRemoveOpen(true)} disabled={busy}>Remove connection</BumbleCDButton>}
          </FormActions>
        </form>
      </FormSection>
      <ConfirmDialog
        opened={removeOpen}
        onClose={() => setRemoveOpen(false)}
        onConfirm={() => void remove()}
        title={`Remove ${initial?.name ?? 'S3 connection'}?`}
        description="Existing backup archives remain in the bucket, but scheduled uploads using this connection will stop until a different destination is selected."
        confirmLabel="Remove connection"
      />
    </BumbleCDStack>
  );
}
