import { useState } from 'react';
import { z } from 'zod';

import { request } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import { PageHeader, WaggleAlert, WaggleButton, WaggleCard, WaggleStack, WaggleTextInput } from '@/ui';

const nameSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80) });
const resultSchema = z.object({ url: z.string().startsWith('/apps/') });

export function NameForm({ bootstrap }: { bootstrap: Bootstrap }) {
  const environment = bootstrap.screen === 'newEnvironment';
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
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
      window.location.assign(result.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save.');
      setBusy(false);
    }
  }

  return (
    <WaggleStack gap="lg">
      <PageHeader title={environment ? 'New environment' : 'New project'} />
      <WaggleCard withBorder maw={560}>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <WaggleStack>
            {error && <WaggleAlert color="red">{error}</WaggleAlert>}
            <WaggleTextInput label="Name" required maxLength={80} value={name}
              onChange={(event) => setName(event.currentTarget.value)} />
            <WaggleButton type="submit" loading={busy}>Create</WaggleButton>
          </WaggleStack>
        </form>
      </WaggleCard>
    </WaggleStack>
  );
}
