import { useState } from 'react';
import { z } from 'zod';
import { request, useResource } from '@/lib/api/client';
import { Section, BumbleCDAlert, BumbleCDButton, BumbleCDCard, BumbleCDGroup, BumbleCDStack, BumbleCDText, BumbleCDTextInput } from '@/ui';

const schema = z.object({ labels: z.record(z.string(), z.string()) });

export function NodeLabels({ path, csrf }: { path: string, csrf: string }) {
  const { data, error, reload, refreshing } = useResource(path, schema);
  const [input, setInput] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [saved, setSaved] = useState(false);
  const original = Object.entries(data?.labels ?? {}).map(([key, value]) => key + '=' + value).join(', ');

  async function save() {
    if (!data || input == null) return;
    setSaving(true);
    setFailure('');
    try {
      await request(path, schema, undefined, { csrf, body: { previous: data.labels, labels: input } });
      setSaved(true);
      setInput(undefined);
      reload();
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Could not update node labels.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="Placement labels" hint="Changing labels may move services to another node.">
      <BumbleCDCard>
        <form onSubmit={event => { event.preventDefault(); void save(); }}>
          <BumbleCDStack>
            <BumbleCDTextInput label="Node labels" description="Separate labels with commas. Clear the field to remove all editable labels."
              placeholder="region=lagos, storage=ssd" value={input ?? original} maxLength={4096}
              disabled={!data || saving || refreshing} onChange={event => { setInput(event.currentTarget.value); setSaved(false); }} />
            {(error || failure) && <BumbleCDAlert color="red">{error?.message || failure}</BumbleCDAlert>}
            <BumbleCDGroup>
              <BumbleCDButton type="submit" loading={saving} disabled={!data || refreshing || input == null || input === original}>Save labels</BumbleCDButton>
              {(error || failure) && <BumbleCDButton variant="default" onClick={() => { setInput(undefined); setFailure(''); reload(); }}>Reload labels</BumbleCDButton>}
              {saved && !error && <BumbleCDText size="sm" role="status">Node labels saved.</BumbleCDText>}
            </BumbleCDGroup>
          </BumbleCDStack>
        </form>
      </BumbleCDCard>
    </Section>
  );
}
