import { useState } from 'react';
import { z } from 'zod';
import { request } from '@/lib/api/client';
import {
  FormFieldGrid, BumbleCDAlert, BumbleCDButton, BumbleCDCheckbox, BumbleCDGroup, BumbleCDModal,
  BumbleCDNativeSelect, BumbleCDNumberInput, BumbleCDStack, BumbleCDText,
} from '@/ui';

const amount = z.number().int().nonnegative().nullable();
const resources = z.object({ services: amount, cpu_millicores: amount, memory_mb: amount, volumes: amount });
export const policySchema = z.object({
  network: z.string(), private: z.boolean(), can_manage: z.boolean(),
  version: z.string().optional(), limits: resources.optional(), usage: resources.optional(),
});

const labels = [
  ['services', 'Services'], ['volumes', 'Named volumes'],
  ['cpu_millicores', 'CPU (millicores)'], ['memory_mb', 'Memory (MiB)'],
] as const;

export function EnvironmentPolicy({ policy, id, csrf, reload }: {
  policy: z.infer<typeof policySchema>, id: number, csrf: string, reload: () => void,
}) {
  const [opened, setOpened] = useState(false);
  const [privateNetwork, setNetwork] = useState(policy.private);
  const [limits, setLimits] = useState(policy.limits);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  if (!policy.can_manage || !limits || !policy.usage) return null;

  const changed = privateNetwork !== policy.private;
  const open = () => {
    setNetwork(policy.private);
    setConfirmed(false);
    setLimits(policy.limits);
    setError('');
    setOpened(true);
  };
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const body = { version: policy.version, private: privateNetwork, confirm_network: confirmed, limits };
      await request('environments/' + id + '/policy/', policySchema, undefined, { csrf, body });
      setOpened(false);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save environment settings.');
    } finally {
      setSaving(false);
    }
  };

  return <>
    <BumbleCDButton variant="default" onClick={open}>Network &amp; quotas</BumbleCDButton>
    <BumbleCDModal opened={opened} onClose={() => !saving && setOpened(false)} title="Network and quotas" size="xl">
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <BumbleCDStack>
          <BumbleCDNativeSelect label="Service network" description={'Current network · ' + policy.network}
            value={privateNetwork ? 'private' : 'shared'} onChange={event => setNetwork(event.currentTarget.value === 'private')}
            data={[{ value: 'private', label: 'Private to this environment' }, { value: 'shared', label: 'Shared across environments' }]} />
          {changed && <BumbleCDAlert color="yellow" title="Network change">
            <BumbleCDCheckbox checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)}
              label="I have stopped all services and will redeploy them on the new network."
              description={privateNetwork ? 'Update cross-environment dependencies before switching.' : 'Other services on the shared network can reach these workloads.'} />
          </BumbleCDAlert>}
          <BumbleCDText size="sm">CPU and memory count per-replica limits across services. Leave a quota blank for no limit. Zero blocks allocation.</BumbleCDText>
          <FormFieldGrid cols={{ base: 1, sm: 2 }}>
            {labels.map(([key, label]) => (
              <BumbleCDNumberInput key={key} label={label} placeholder="Unlimited"
                description={policy.usage?.[key] == null ? 'Some replicas have no limit' : 'Allocated · ' + policy.usage[key]}
                min={0} max={2147483647} allowDecimal={false} allowNegative={false}
                value={limits[key] ?? ''} onChange={value => setLimits({ ...limits, [key]: value === '' ? null : Number(value) })} />
            ))}
          </FormFieldGrid>
          {error && <BumbleCDAlert color="red">{error}</BumbleCDAlert>}
          <BumbleCDGroup justify="flex-end">
            <BumbleCDButton variant="default" disabled={saving} onClick={() => setOpened(false)}>Cancel</BumbleCDButton>
            <BumbleCDButton type="submit" loading={saving} disabled={changed && !confirmed}>Save settings</BumbleCDButton>
          </BumbleCDGroup>
        </BumbleCDStack>
      </form>
    </BumbleCDModal>
  </>;
}
