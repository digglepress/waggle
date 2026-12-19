import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { request } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  PageHeader, Section, BumbleCDAccordion, BumbleCDAlert, BumbleCDBadge, BumbleCDButton, BumbleCDCheckbox, BumbleCDGroup,
  BumbleCDNativeSelect, BumbleCDNumberInput, BumbleCDPaper, BumbleCDSimpleGrid, BumbleCDStack, BumbleCDText, BumbleCDTextInput,
} from '@/ui';
import { columns, label, problemText, saved, type Definition, type Details, type Parameter } from './contracts';

export function Members({ people, selected, change }: {
  people: Details['people']; selected: number[]; change: (members: number[]) => void;
}) {
  if (!people) return null;
  return <Section title="Member access" hint="Members also need the corresponding role permissions. Owners always have access.">
    <BumbleCDSimpleGrid cols={columns}>
      {people.map(p => <BumbleCDCheckbox label={p.username} key={p.id} checked={selected.includes(p.id)}
        onChange={e => change(e.currentTarget.checked ? [...selected, p.id] : selected.filter(id => id !== p.id))} />)}
    </BumbleCDSimpleGrid>
  </Section>;
}

function ParameterEditor({ field: f, capture, change, connections, kind }: {
  connections: Details['connections']; kind: string;
  field: Parameter; capture: boolean; change: (patch: Partial<Parameter>) => void;
}) {
  const env = f.key.startsWith('env.');
  const secret = f.type === 'secret';
  const connection = f.key === 'connection' || f.key === 'build_registry';
  const sources = connections.filter(c => c.kind === (f.key === 'connection' ? kind : 'registry'));
  const summary = connection ? sources.find(c => String(c.id) === f.default)?.name : f.default;
  const types = env ? ['text', 'number', 'boolean', 'selection', 'secret']
    : ['number', 'boolean'].includes(f.type) ? [f.type] : ['text', 'selection'];
  const defaults = { label: 'Default value', description: 'Inherited unless overridden.', value: f.default };
  return <BumbleCDAccordion.Item value={f.key}>
    <BumbleCDAccordion.Control>
      <BumbleCDGroup justify="space-between" gap="sm" pr="md">
        <BumbleCDText span size="sm" fw={600}>{f.name || f.key}</BumbleCDText>
        <BumbleCDGroup gap="xs">
          <BumbleCDText span size="xs" lineClamp={1} maw={220}>{secret ? 'Provided at creation' : f.retain ? 'Use existing value' : summary || 'No default'}</BumbleCDText>
          <BumbleCDBadge variant="default" size="sm">{!f.configurable ? 'Locked' : connection ? 'Connection' : f.type}</BumbleCDBadge>
        </BumbleCDGroup>
      </BumbleCDGroup>
    </BumbleCDAccordion.Control>
    <BumbleCDAccordion.Panel>
      <BumbleCDStack gap="md">
        <BumbleCDSimpleGrid cols={columns}>
          <BumbleCDTextInput label="Parameter name" description={'Maps to ' + f.key} value={f.name} maxLength={220}
            placeholder="Parameter name" required onChange={e => change({ name: e.currentTarget.value })} />
          <BumbleCDTextInput label="Description" description="Help shown when configuring a service." placeholder="Describe this setting"
            value={f.description} maxLength={500} onChange={e => change({ description: e.currentTarget.value })} />
          <BumbleCDNativeSelect label="Value type" description="How this input is validated." value={f.type}
            disabled={types.length === 1} data={types.map(t => ({ value: t, label: connection ? 'Connection' : t[0]!.toUpperCase() + t.slice(1) }))}
            onChange={e => change({ type: e.currentTarget.value, default: '', retain: false, options: [], configurable: true, required: true })} />
          {f.type === 'selection' && <BumbleCDTextInput label="Options" placeholder="staging,production" description="Separate values with commas."
            value={f.options.join(',')} onChange={e => change({ options: e.currentTarget.value.split(',') })} />}
          {connection && <BumbleCDNativeSelect {...defaults}
            data={[{ value: '', label: 'No default' }, ...sources.map(c => ({ value: String(c.id), label: c.name + ' · ' + c.host }))]}
            onChange={e => change({ default: e.currentTarget.value })} />}
          {!connection && !secret && !f.retain && (f.type === 'boolean' || f.type === 'selection'
            ? <BumbleCDNativeSelect {...defaults} data={['', ...(f.type === 'boolean' ? ['true', 'false'] : [...new Set(f.options.map(s => s.trim()).filter(Boolean))])]}
                onChange={e => change({ default: e.currentTarget.value })} />
            : f.type === 'number'
              ? <BumbleCDNumberInput {...defaults} allowDecimal={false} placeholder="No default" onChange={v => change({ default: String(v) })} />
              : <BumbleCDTextInput {...defaults} placeholder="No default" onChange={e => change({ default: e.currentTarget.value })} />)}
        </BumbleCDSimpleGrid>
        <BumbleCDGroup>
          <BumbleCDCheckbox label="Allow overrides" disabled={secret} checked={f.configurable} onChange={e => change({ configurable: e.currentTarget.checked })} />
          <BumbleCDCheckbox label="Required" disabled={secret} checked={f.required} onChange={e => change({ required: e.currentTarget.checked })} />
          {capture && env && !secret && <BumbleCDCheckbox label="Reuse the original value as a non-secret default"
            checked={!!f.retain} onChange={e => change({ retain: e.currentTarget.checked, default: '' })} />}
        </BumbleCDGroup>
      </BumbleCDStack>
    </BumbleCDAccordion.Panel>
  </BumbleCDAccordion.Item>;
}

export function Editor({ bootstrap, definition, name: initialName, existing, people, source, onSaved, connections = existing?.connections ?? [] }: {
  connections?: Details['connections'];
  bootstrap: Bootstrap; definition: Definition; name: string; existing?: Details; people?: Details['people']; source?: number; onSaved?: () => void;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(existing?.description ?? '');
  const [notes, setNotes] = useState('');
  const [members, setMembers] = useState(existing?.members ?? []);
  const [sections, setSections] = useState(definition.sections);
  const [fields, setFields] = useState(definition.fields);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancel = existing ? '/stacks/' + existing.id + '/' : '/apps/' + source + '/';
  async function save() {
    if (!z.string().trim().min(1).max(100).safeParse(name).success) return setError('Enter a stack name.');
    const path = existing ? 'stacks/' + existing.id + '/versions/' : 'services/' + source + '/stacks/';
    setBusy(true);
    setError('');
    try {
      const result = await request(path, saved, undefined, { csrf: bootstrap.csrf, body: {
        name, description, notes, revision: existing?.version, members: people ? members : undefined, sections,
        fields: fields.filter(f => sections.includes(f.section)).map(f => ({ ...f, options: f.options.map(s => s.trim()) })),
      } });
      onSaved?.();
      await navigate('/stacks/' + result.id + '/');
    } catch (e) { setError(problemText(e)); } finally { setBusy(false); }
  }
  return <BumbleCDStack gap="xl">
    <PageHeader eyebrow={'Stacks / ' + label(definition.kind)} title={existing ? 'Edit Stack' : 'Save as Stack'}
      description="Each version creates independent services. Changes leave existing deployments untouched." />
    <BumbleCDPaper withBorder p="lg">
      <BumbleCDSimpleGrid cols={columns}>
        <BumbleCDTextInput label="Stack name" required description="Unique in this BumbleCD installation." placeholder="django-api" value={name} maxLength={100} onChange={e => setName(e.currentTarget.value)} />
        <BumbleCDTextInput label="Description" description="Help team members choose this stack." placeholder="API service" value={description} maxLength={500} onChange={e => setDescription(e.currentTarget.value)} />
        <BumbleCDTextInput label="Version notes" description={'Saved with version ' + ((existing?.version ?? 0) + 1) + '.'} placeholder="What changed?" value={notes} maxLength={500} onChange={e => setNotes(e.currentTarget.value)} />
      </BumbleCDSimpleGrid>
    </BumbleCDPaper>
    <Section title="Configuration" hint="Choose sections to include. Expand a parameter to change its type, default or override rules.">
      <BumbleCDPaper withBorder p="lg">
        <BumbleCDStack gap="lg">
          <BumbleCDSimpleGrid cols={columns}>
            {definition.sections.map(section => <BumbleCDCheckbox key={section} label={section} disabled={section === 'Service configuration'}
              checked={sections.includes(section)} onChange={e => setSections(e.currentTarget.checked ? [...sections, section] : sections.filter(s => s !== section))} />)}
          </BumbleCDSimpleGrid>
          <BumbleCDText size="sm">Only share safe defaults. Variable values are excluded unless explicitly retained. Supply new hostnames for each copy.</BumbleCDText>
          <BumbleCDAccordion multiple defaultValue={['Service configuration']}>
            {definition.sections.filter(section => sections.includes(section)).map(section => {
              const items = fields.filter(f => f.section === section);
              return <BumbleCDAccordion.Item key={section} value={section}>
                <BumbleCDAccordion.Control fw={600}>{section}</BumbleCDAccordion.Control>
                <BumbleCDAccordion.Panel>
                  {section === 'Service configuration' && definition.image && <BumbleCDText size="sm">{definition.image} · Generated credentials and independent storage</BumbleCDText>}
                  {section === 'Volumes' ? <BumbleCDText size="sm">{definition.volumes.map(v => (v.name || v.source || 'Temporary memory') + ' → ' + v.target).join(', ') || 'No extra mounts'}</BumbleCDText>
                    : section === 'Domains' ? <BumbleCDText size="sm">{definition.routes.length} route settings. Hostnames are excluded.</BumbleCDText>
                    : items.length ? <BumbleCDAccordion multiple>{items.map(f => <ParameterEditor key={f.key} field={f} capture={!existing} connections={connections} kind={definition.kind}
                        change={patch => setFields(prev => prev.map(v => v.key === f.key ? { ...v, ...patch } : v))} />)}</BumbleCDAccordion>
                    : !definition.image || section !== 'Service configuration' ? <BumbleCDText size="sm">No settings in this section.</BumbleCDText> : null}
                </BumbleCDAccordion.Panel>
              </BumbleCDAccordion.Item>;
            })}
          </BumbleCDAccordion>
        </BumbleCDStack>
      </BumbleCDPaper>
    </Section>
    <Members people={people} selected={members} change={setMembers} />
    {error && <BumbleCDAlert color="red" role="alert">{error}</BumbleCDAlert>}
    <BumbleCDGroup justify="flex-end">
      <BumbleCDButton component={Link} variant="default" to={cancel}>Cancel</BumbleCDButton>
      <BumbleCDButton loading={busy} onClick={save}>{existing ? 'Save new version' : 'Save Stack'}</BumbleCDButton>
    </BumbleCDGroup>
  </BumbleCDStack>;
}
