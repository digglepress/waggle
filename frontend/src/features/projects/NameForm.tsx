import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { z } from 'zod';

import { request } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { useDraft, useUnsavedChanges } from '@/lib/hooks';
import {
  FormActions, FormSection, PageHeader, BumbleCDAlert, BumbleCDButton, BumbleCDTextInput,
} from '@/ui';

const nameSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80) });
const resultSchema = z.object({ url: z.string().startsWith('/apps/') });

function toSlugPreview(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function NameForm({ bootstrap }: { bootstrap: Bootstrap }) {
  const navigate = useNavigate();
  const environment = bootstrap.screen === 'newEnvironment';
  const [name, setName, clearDraft] = useDraft('bumblecd-draft:' + bootstrap.screen + ':' + (bootstrap.id ?? 'new'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useUnsavedChanges(!busy && name.trim().length > 0);
  const slug = toSlugPreview(name);

  async function save() {
    if (busy) return;
    const parsed = nameSchema.safeParse({ name });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a valid name.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const path = environment ? 'projects/' + bootstrap.id + '/' : 'projects/';
      const result = await request(path, resultSchema, undefined, { body: parsed.data, csrf: bootstrap.csrf });
      clearDraft();
      void navigate(result.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save.');
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow={environment ? 'Project / New environment' : 'Workspace / New project'}
        title={environment ? 'New environment' : 'New project'}
        description={environment
          ? 'Add a deployment target to this project. Environments keep configuration and services separate.'
          : 'Create a project to group related environments, applications, and databases.'}
      />

      <FormSection
        title={environment ? 'Environment details' : 'Project details'}
        description="BumbleCD generates a URL-safe slug from the name. You can change the display name later."
      >
        {error && <BumbleCDAlert color="red" title="Could not save">{error}</BumbleCDAlert>}
        <form className="wg-form wg-form-narrow" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <BumbleCDTextInput
            label="Name"
            description={environment ? 'For example Staging or Production.' : 'For example Customer portal or Internal tools.'}
            required
            maxLength={80}
            value={name}
            onChange={(event) => { setName(event.currentTarget.value); if (error) setError(''); }}
            error={error || undefined}
            autoComplete="off"
            data-autofocus
          />
          {slug && (
            <div className="wg-slug-preview" aria-live="polite">
              <span>Slug preview</span>
              <code>{slug}</code>
            </div>
          )}
          <FormActions hint={name.trim() ? 'Draft saved for this browser session.' : undefined}>
            <BumbleCDButton type="submit" loading={busy} disabled={busy}>
              Create
            </BumbleCDButton>
            <BumbleCDButton
              component={Link}
              to={environment ? '/apps/projects/' + bootstrap.id + '/' : '/apps/'}
              variant="default"
            >
              Cancel
            </BumbleCDButton>
          </FormActions>
        </form>
      </FormSection>
    </>
  );
}
