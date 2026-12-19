import { BumbleCDNativeSelect, BumbleCDPasswordInput, BumbleCDTextarea, BumbleCDTextInput } from '@/ui';

type Props = { field: string; value: string; update: (value: string) => void; manager: string; kind: string; engine: string };
const labels: Record<string, string> = {
  access_key: 'Access key ID', user: 'Username', ttl: 'TTL in seconds', values: 'Values', identity: 'Record identifier',
  destination: 'Destination path', key: 'Key', prefix: 'Prefix', filter: 'Filter (JSON)', text: 'File contents',
};
const hints: Record<string, string> = {
  ttl: 'Use 0 to keep the key without expiration.', identity: 'JSON object with the exact primary key fields.',
  schema: 'Defaults to public.', prefix: 'Optional. For folders, include the trailing slash.',
  filter: 'Exact matches only, e.g. {"state":"active"}.', column: 'Column to filter on.', sort: 'Column to order by.',
  values: 'Enter a JSON object with field names and values.', search: 'Optional search term.',
};
export function Field({ field, value, update, manager, kind, engine }: Props) {
  const options: Record<string, string[]> = {
    kind: ['string', 'hash', 'list', 'set', 'zset'], unique: ['no', 'yes'], access: ['read', 'write'],
    privilege: manager === 'clickhouse' ? ['SELECT', 'INSERT', 'ALTER UPDATE', 'ALTER DELETE'] : ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALL'],
  };
  if (engine === 'postgres') options.privilege?.push('CONNECT', 'USAGE');
  if (manager === 'mongodb') options.role = ['read', 'readWrite', 'dbAdmin'];
  const label = labels[field] ?? field.charAt(0).toUpperCase() + field.slice(1);
  if (field === 'password') return <BumbleCDPasswordInput label="Password" autoComplete="new-password" description="At least 12 characters."
    value={value} onChange={e => update(e.currentTarget.value)} />;
  if (options[field]) return <BumbleCDNativeSelect label={label} data={['', ...options[field]]} value={value} onChange={e => update(e.currentTarget.value)} />;
  let hint = hints[field];
  if (manager === 'redis' && field === 'values') hint = kind === 'string' ? 'Plain text' :
    ['list', 'set'].includes(kind) ? 'Enter a JSON array.' : 'Enter a JSON object. Sorted set values are scores.';
  if (manager === 'redis' && field === 'search') hint = 'Glob pattern, e.g. cache:*';
  if (manager === 'clickhouse' && field === 'identity') hint = 'Exact JSON match. ClickHouse mutations apply to all matching rows at execution.';
  if (['values', 'identity', 'filter', 'text'].includes(field)) return <BumbleCDTextarea label={label} value={value} description={hint} spellCheck={false}
    style={{ gridColumn: '1 / -1' }} autosize minRows={field === 'text' ? 12 : 3} maxRows={24} onChange={e => update(e.currentTarget.value)} />;
  return <BumbleCDTextInput label={label} value={value} description={hint} onChange={e => update(e.currentTarget.value)} />;
}
