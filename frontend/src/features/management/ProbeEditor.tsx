import { z } from 'zod';

import { FormFieldGrid, BumbleCDDivider, BumbleCDNativeSelect, BumbleCDStack, BumbleCDText, BumbleCDTextInput } from '@/ui';

const stages = [
  ['startup', 'Startup', 'Wait before running other checks.'],
  ['readiness', 'Readiness', 'Route traffic only to ready replicas.'],
  ['liveness', 'Liveness', 'Replace unhealthy replicas.'],
] as const;
const timings = [
  ['delay', 'Initial delay (s)', 'Wait before the first check.', 0, 3600],
  ['interval', 'Interval (s)', 'Time between checks.', 1, 3600],
  ['timeout', 'Timeout (s)', 'Time allowed for one check.', 1, 20],
  ['successes', 'Success threshold', 'Consecutive passes to become healthy.', 1, 100],
  ['failures', 'Failure threshold', 'Consecutive failures before taking action.', 1, 100],
] as const;
const methods = z.enum(['http', 'https', 'tcp', 'command']);
const check = z.object({
  type: methods, port: z.number().optional(), command: z.string().optional(),
  path: z.string().optional(), host: z.string().optional(),
  delay: z.number(), interval: z.number(), timeout: z.number(), successes: z.number(), failures: z.number(),
});
export const probesSchema = z.object({ startup: check.optional(), readiness: check.optional(), liveness: check.optional() });
export type Probes = z.infer<typeof probesSchema>;
type Check = z.infer<typeof check>;

export function ProbeEditor({ value, onChange }: { value: Probes, onChange: (value: Probes) => void }) {
  function change(kind: keyof Probes, method: string) {
    const next = { ...value };
    if (!method) {
      delete next[kind];
    } else {
      const type = methods.parse(method);
      const previous = value[kind];
      const { delay, interval, timeout, successes, failures } = previous ??
        { delay: 0, interval: 10, timeout: 3, successes: 1, failures: 3 };
      next[kind] = {
        type, delay, interval, timeout, successes, failures,
        ...(type === 'command' ? { command: '' } : { port: previous?.port ?? 80 }),
        ...(['http', 'https'].includes(type) ? { path: previous?.path ?? '/', host: previous?.host ?? '' } : {}),
      };
    }
    onChange(next);
  }

  return (
    <BumbleCDStack gap="md">
      <BumbleCDDivider />
      <div>
        <BumbleCDText fw={600}>Advanced health checks</BumbleCDText>
        <BumbleCDText size="sm">
          Startup and liveness replace the Docker health check. Readiness controls traffic through BumbleCD’s proxy.
          Deploy to apply changes.
        </BumbleCDText>
      </div>
      <FormFieldGrid>
        {stages.map(([kind, label, description]) => (
          <BumbleCDNativeSelect
            key={kind} label={label} description={description}
            data={[{ value: '', label: 'Off' }, ...methods.options.map(m => ({ value: m, label: m === 'command' ? 'Command' : m.toUpperCase() }))]}
            value={value[kind]?.type ?? ''} onChange={event => change(kind, event.currentTarget.value)}
          />
        ))}
      </FormFieldGrid>
      {stages.map(([kind, title]) => {
        const current = value[kind];
        if (!current) return null;
        const update = (patch: Partial<Check>) => onChange({ ...value, [kind]: { ...current, ...patch } });
        return (
          <BumbleCDStack key={kind} gap="xs" role="group" aria-label={title + ' settings'}>
            <BumbleCDDivider />
            <BumbleCDText fw={600} size="sm">{title} settings</BumbleCDText>
            {current.type === 'command' && (
              <BumbleCDTextInput
                label="Command" description="Runs inside each replica using /bin/sh and timeout. Exit zero to pass."
                required maxLength={500} value={current.command} onChange={event => update({ command: event.currentTarget.value })}
              />
            )}
            <FormFieldGrid>
              {current.type !== 'command' && (
                <BumbleCDTextInput
                  label="Container port" description="Private port on each replica." type="number" min={1} max={65535} required
                  value={current.port || ''} onChange={event => update({ port: Number(event.currentTarget.value) })}
                />
              )}
              {(current.type === 'http' || current.type === 'https') && <>
                <BumbleCDTextInput label="Path" description="Return HTTP 200–399 to pass." placeholder="/ready"
                  required value={current.path} onChange={event => update({ path: event.currentTarget.value })} />
                <BumbleCDTextInput label="Host" description="Optional Host header and TLS server name." placeholder="api.example.com"
                  value={current.host} onChange={event => update({ host: event.currentTarget.value })} />
              </>}
              {timings.map(([key, label, description, min, max]) => (
                <BumbleCDTextInput
                  key={key} label={label} description={description} type="number" min={min} max={max} required
                  value={current[key] < 0 ? '' : current[key]}
                  onChange={event => update({ [key]: event.currentTarget.value === '' ? -1 : Number(event.currentTarget.value) })}
                />
              ))}
            </FormFieldGrid>
          </BumbleCDStack>
        );
      })}
    </BumbleCDStack>
  );
}
