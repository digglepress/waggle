import { lazy, useState } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { request, useResource } from '@/lib/api/client';
import type { Bootstrap } from '@/lib/api/contracts';
import {
  ErrorState, LoadingState, PageHeader, BumbleCDAlert, BumbleCDButton, BumbleCDCard, BumbleCDCheckbox, BumbleCDGroup,
  BumbleCDScrollArea, BumbleCDSimpleGrid, BumbleCDStack, BumbleCDTable, BumbleCDText, BumbleCDTextInput,
} from '@/ui';
import { Field } from './Fields';

const DatabaseTree = lazy(() => import('./DatabaseTree'));
const Transfer = lazy(() => import('./Transfer'));
const schema = z.object({
  name: z.string(), engine: z.string(), manager: z.string(), outdated: z.boolean(), owner: z.boolean(),
  members: z.array(z.object({ id: z.number(), username: z.string() })), assigned: z.array(z.number()),
  actions: z.array(z.object({ name: z.string(), title: z.string(), group: z.string(), fields: z.array(z.string()), confirm: z.boolean() })),
});
const resultSchema = z.object({
  message: z.string().optional(), next: z.string().optional(), primary: z.array(z.string()).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).optional(), text: z.string().optional(),
});
type Fields = Record<string, string>;
type Row = Record<string, unknown>;
type Meta = z.infer<typeof schema>;
const objectSchema = z.record(z.string(), z.unknown()).refine(obj => Object.keys(obj).length > 0);
const listSchema = z.array(z.unknown()).min(1);

function invalidField(fields: string[], inputs: Fields, manager: string) {
  for (const field of fields) {
    if (!['values', 'identity', 'filter'].includes(field)) continue;
    if (field === 'filter' && !inputs.filter) continue;
    const kind = manager === 'redis' ? inputs.kind : '';
    if (kind === 'string') continue;
    const list = kind === 'list' || kind === 'set';
    const shape = list ? listSchema : objectSchema;
    try {
      const parsed: unknown = JSON.parse(inputs[field] ?? '');
      if (shape.safeParse(parsed).success) continue;
    } catch { /* Include a field-specific message below. */ }
    return 'Enter a non-empty JSON ' + (list ? 'array' : 'object') + ' for ' + field + '.';
  }
}

function display(value: unknown) {
  return typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
}

export default function Manager({ bootstrap }: { bootstrap: Bootstrap }) {
  const base = 'services/' + bootstrap.id + '/manage/';
  const { data, error, loading, reload } = useResource(base, schema);
  if (loading) return <LoadingState label="Loading manager" rows={3} />;
  if (!data || error) return <ErrorState title="Manager unavailable" description={error?.message} onRetry={reload} />;
  return <Console key={base} base={base} bootstrap={bootstrap} data={data} reload={reload} />;
}

function Console({ base, bootstrap, data, reload }: { base: string; bootstrap: Bootstrap; data: Meta; reload: () => void }) {
  const { csrf } = bootstrap;
  const { actions, manager, name } = data;
  const [selected, select] = useState(actions[0]?.name ?? 'members');
  const [assigned, setAssigned] = useState(data.assigned);
  const [values, setValues] = useState<Fields>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<z.infer<typeof resultSchema>>({});
  const action = actions.find(a => a.name === selected);
  const path = base + manager + '/';
  const groups = [...new Set(actions.map(a => a.group))];
  const root = '/apps/' + bootstrap.id + '/';
  const columns = [...new Set(result.rows?.flatMap(row => Object.keys(row)))];
  const allowed = (op: string) => actions.some(a => a.name === op);
  const context = ['database', 'schema', 'table', 'collection', 'bucket', 'prefix', 'key', 'access_key', 'user'];
  function selection(fields: Fields) {
    return { ...Object.fromEntries(Object.entries(values).filter(([k]) => context.includes(k))), ...fields };
  }

  function change(op: string, fields: Fields = {}) {
    if (busy || (op !== 'members' && !allowed(op))) return;
    select(op);
    setValues(selection(fields));
    setResult({});
    setProblem('');
  }

  async function execute(op: string, inputs: Fields, cursor = '') {
    if (busy) return;
    const current = actions.find(a => a.name === op);
    if (!current && !(data.owner && op === 'members')) return;
    const invalid = current && invalidField(current.fields, inputs, manager);
    if (invalid) return setProblem(invalid);
    setBusy(true);
    setProblem('');
    setResult({});
    const body = current ? {
      ...Object.fromEntries(current.fields.map(k => [k, inputs[k] ?? ''])),
      action: op, confirm: inputs.confirm ?? '', cursor, offset: cursor || '0',
    } : { members: assigned };
    try {
      const answer = await request(current ? path : base, resultSchema, undefined, { csrf, body });
      if (answer.text !== undefined && allowed('save')) {
        select('save');
        setValues({ bucket: inputs.bucket ?? '', key: inputs.key ?? '', text: answer.text });
      } else {
        setValues({ ...inputs, confirm: '', password: '' });
        setResult(answer);
      }
      if (op === 'migrate') { reload(); select('overview'); }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not complete this operation.');
    } finally { setBusy(false); }
  }

  function visit(op: string, fields: Fields) {
    change(op, fields);
    if (allowed(op)) void execute(op, selection(fields));
  }
  function rowActions(row: Row) {
    const controls: React.ReactNode[] = [];
    function link(op: string, label: string, fields: Fields, load = false) {
      if (allowed(op)) controls.push(<BumbleCDButton key={op} variant="subtle" size="compact-xs" disabled={busy}
        onClick={() => load ? visit(op, fields) : change(op, fields)}>{label}</BumbleCDButton>);
    }
    if (selected === 'databases') {
      link(manager === 'mongodb' ? 'collections' : 'tables', 'Explore', { database: display(row.name), table: '', schema: '' }, true);
    } else if (selected === 'tables' || selected === 'collections') {
      const fields = { database: values.database ?? '', schema: display(row.schema_name), [selected === 'tables' ? 'table' : 'collection']: display(row.name) };
      link('rows', 'Browse', fields, true);
      link('structure', 'Structure', fields, true);
      link('indexes', 'Indexes', fields, true);
    } else if (selected === 'rows' && result.primary?.length) {
      const identity = JSON.stringify(Object.fromEntries(result.primary.map(key => [key, row[key]])));
      link('edit', 'Edit', { identity, values: JSON.stringify(row, null, 2) });
      link('delete', 'Delete', { identity });
    } else if (selected === 'keys' && manager === 'redis') {
      link('get', 'Open', { key: display(row.key) }, true);
    } else if (selected === 'get') {
      link('edit', 'Edit', { key: display(row.key), kind: display(row.kind), values: display(row.values), ttl: String(Math.max(0, Number(row.ttl))) });
    } else if (selected === 'buckets') {
      const bucket = display(row.bucket);
      link('objects', 'Browse', { bucket, prefix: '' }, true);
      link('inspect', 'Inspect', { bucket }, true);
      link('backup', 'Use for BumbleCD backups', { bucket });
    } else if (selected === 'objects') {
      const key = display(row.key);
      if (row.type === 'Folder') link('objects', 'Open folder', { bucket: values.bucket ?? '', prefix: key }, true);
      else {
        link('text', 'Open', { bucket: values.bucket ?? '', key }, true);
        link('download', 'Download', { key });
        link('delete_object', 'Delete', { key });
      }
    } else if (selected === 'keys' && manager === 'storage') {
      link('permissions', 'Permissions', { access_key: display(row.access_key) });
    }
    return <BumbleCDGroup wrap="nowrap" gap="xs">{controls}</BumbleCDGroup>;
  }
  const crumbs = (values.prefix ?? '').split('/').filter(Boolean);
  return <BumbleCDStack gap="lg">
    <PageHeader eyebrow={data.engine + ' / Manage'} title={name} actions={<BumbleCDGroup>
      {manager === 'sql' && <BumbleCDButton component={Link} to={root + 'backups/?database=' + encodeURIComponent(values.database ?? '')} variant="default">Backups</BumbleCDButton>}
      {manager === 'storage' && <BumbleCDButton component={Link} to={root + 'domains/'} variant="default">Domains</BumbleCDButton>}
      <BumbleCDButton component={Link} to={root + 'edit/'} variant="default">Settings</BumbleCDButton>
    </BumbleCDGroup>} />
    {data.outdated && <BumbleCDAlert color="yellow">The installed configuration differs from the current template.</BumbleCDAlert>}
    <BumbleCDGroup gap="xs">
      {groups.map(group => <BumbleCDButton key={group} disabled={busy} variant={action?.group === group ? 'filled' : 'default'}
        onClick={() => change(actions.find(a => a.group === group)!.name)}>{group}</BumbleCDButton>)}
      {data.owner && <BumbleCDButton disabled={busy} variant={selected === 'members' ? 'filled' : 'default'} onClick={() => change('members')}>Member access</BumbleCDButton>}
    </BumbleCDGroup>
    <BumbleCDCard withBorder>
      <BumbleCDStack>
        {action && allowed('databases') && ['Databases', 'Records', 'Documents'].includes(action.group) && (
          <DatabaseTree path={path} csrf={csrf} mongo={manager === 'mongodb'} browse={allowed('rows')} open={visit} />
        )}
        {action && <>
          <BumbleCDGroup gap="xs">{actions.filter(a => a.group === action.group).map(a =>
            <BumbleCDButton key={a.name} size="xs" variant={a.name === selected ? 'light' : 'subtle'} disabled={busy} onClick={() => change(a.name)}>{a.title}</BumbleCDButton>)}</BumbleCDGroup>
          {selected === 'objects' && values.bucket && <BumbleCDGroup gap="xs">
            {[values.bucket, ...crumbs].map((part, i) => <BumbleCDButton key={i} size="compact-xs" variant="subtle"
              onClick={() => visit('objects', { bucket: values.bucket ?? '', prefix: i ? crumbs.slice(0, i).join('/') + '/' : '' })}>{part} /</BumbleCDButton>)}
          </BumbleCDGroup>}
          <BumbleCDSimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
            {action.fields.filter(k => k !== 'file').map(k => <Field key={k} manager={manager} engine={data.engine} kind={values.kind ?? 'string'} field={k}
              value={values[k] ?? ''} update={value => { setValues({ ...values, [k]: value, confirm: '' }); setProblem(''); setResult({}); }} />)}
          </BumbleCDSimpleGrid>
          {action.confirm && <BumbleCDTextInput label={'Type ' + name + ' to confirm'} value={values.confirm ?? ''}
            onChange={e => setValues({ ...values, confirm: e.currentTarget.value })} />}
          {selected === 'upload' ? <Transfer path={path} csrf={csrf} bucket={values.bucket ?? ''} prefix={values.prefix ?? ''}
            done={() => allowed('objects') ? visit('objects', values) : setResult({ message: 'Upload complete.' })} />
            : selected === 'download' ? <form method="post" action={'/api/ui/v1/' + path}>
              <input type="hidden" name="csrfmiddlewaretoken" value={csrf} />
              <input type="hidden" name="action" value="download" />
              <input type="hidden" name="bucket" value={values.bucket ?? ''} />
              <input type="hidden" name="key" value={values.key ?? ''} />
              <BumbleCDButton type="submit">Download</BumbleCDButton>
            </form> : <BumbleCDGroup>
              <BumbleCDButton loading={busy} color={action.confirm ? 'red' : undefined}
                disabled={action.confirm && name !== values.confirm} onClick={() => void execute(selected, values)}>
                {selected === 'overview' ? 'Check health and statistics' : action.title}
              </BumbleCDButton>
            </BumbleCDGroup>}
        </>}
        {selected === 'members' && data.owner && <>
          <BumbleCDText size="sm">Members also need the matching role permissions. Owners always have access.</BumbleCDText>
          {data.members.map(user => <BumbleCDCheckbox key={user.id} label={user.username} checked={assigned.includes(user.id)}
            onChange={e => setAssigned(e.currentTarget.checked ? [...assigned, user.id] : assigned.filter(id => id !== user.id))} />)}
          <BumbleCDGroup><BumbleCDButton loading={busy} onClick={() => void execute('members', {})}>Save assignments</BumbleCDButton></BumbleCDGroup>
        </>}
        {!action && !data.owner && <BumbleCDText>No management operations are available for this account.</BumbleCDText>}
        {problem && <BumbleCDAlert color="red">{problem}</BumbleCDAlert>}
        {result.message && <BumbleCDAlert color="green">{result.message}</BumbleCDAlert>}
        {result.text !== undefined && <pre>{result.text}</pre>}
        {result.rows && (result.rows.length ? <BumbleCDScrollArea>
          <BumbleCDTable withRowBorders highlightOnHover>
            <BumbleCDTable.Thead><BumbleCDTable.Tr>{columns.map(col => <BumbleCDTable.Th key={col}>{col}</BumbleCDTable.Th>)}<BumbleCDTable.Th /></BumbleCDTable.Tr></BumbleCDTable.Thead>
            <BumbleCDTable.Tbody>{result.rows.map((row, i) => <BumbleCDTable.Tr key={i}>
              {columns.map(col => <BumbleCDTable.Td key={col} style={{ maxWidth: 480, overflowWrap: 'anywhere' }}>{display(row[col])}</BumbleCDTable.Td>)}
              <BumbleCDTable.Td>{rowActions(row)}</BumbleCDTable.Td>
            </BumbleCDTable.Tr>)}</BumbleCDTable.Tbody>
          </BumbleCDTable>
        </BumbleCDScrollArea> : <BumbleCDText size="sm">No matching entries on this page.</BumbleCDText>)}
        {result.next && <BumbleCDGroup><BumbleCDButton variant="default" onClick={() => void execute(selected, values, result.next)}>Next page</BumbleCDButton></BumbleCDGroup>}
      </BumbleCDStack>
    </BumbleCDCard>
  </BumbleCDStack>;
}
