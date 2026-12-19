import { useEffect, useState } from 'react';
import { z } from 'zod';

import { BumbleCDLoader, BumbleCDNativeSelect } from '@/ui';

const repository = z.object({
  url: z.string().min(1), name: z.string().min(1), default_branch: z.string().optional(),
}).transform((item) => ({ value: item.url, label: item.name, defaultBranch: item.default_branch }));
const branch = z.string().min(1).transform((name) => ({ value: name, label: name }));
type Option = { value: string; label: string; defaultBranch?: string };
type Source = {
  path: string;
  options: Map<string, Option>;
  loading?: boolean;
  failed?: boolean;
  loadMore?: () => void;
};
const loadMoreValue = ':load-more';

function useGitOptions(path: string, schema: z.ZodType<Option>, autoPage: boolean) {
  const [result, setResult] = useState<Source>();
  useEffect(() => {
    if (!path) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const pageSchema = z.object({ items: z.array(schema), next: z.string() });
    const loaded = new Set<string>();

    async function load(cursor: string, previous: Map<string, Option>) {
      setResult({ path, options: previous, loading: true });
      const options = new Map(previous);
      try {
        do {
          if (loaded.has(cursor)) throw new Error('The Git provider repeated a page.');
          const url = new URL(path, window.location.origin);
          url.searchParams.set('cursor', cursor);
          const response = await fetch(url, { signal, credentials: 'same-origin' });
          if (!response.ok) throw new Error('Git request failed.');
          const page = pageSchema.parse(await response.json());
          if (signal.aborted) return;
          loaded.add(cursor);
          for (const item of page.items) options.set(item.value, item);
          cursor = page.next;
        } while (autoPage && cursor);
        setResult({ path, options, loadMore: cursor ? () => load(cursor, options) : undefined });
      } catch {
        if (!signal.aborted) setResult({ path, options, failed: true, loadMore: () => load(cursor, options) });
      }
    }

    void load('', new Map());
    return () => controller.abort();
  }, [path, schema, autoPage]);

  return result?.path === path ? result : undefined;
}

export function useGitSource(account: string, repo: string) {
  const base = account && '/apps/connections/' + account + '/git/';
  const repositories = useGitOptions(base && base + 'repositories/', repository, false);
  const branches = useGitOptions(base && repo ? base + 'branches/?repository=' + encodeURIComponent(repo) : '', branch, true);
  const preferred = repositories?.options.get(repo)?.defaultBranch;
  const defaultBranch = preferred && branches?.options.has(preferred) ? preferred : '';
  return { repositories, branches, defaultBranch };
}

export function GitSourceSelect({ field, source, value, onChange }: {
  field: { name: string; label: string; disabled: boolean; errors: string[] };
  source?: Source;
  value: string;
  onChange: (value: string) => void;
}) {
  const isRepo = field.name === 'repository';
  const noun = isRepo ? 'repositories' : 'branches';
  const { options, loading, failed, loadMore } = source ?? {};
  const placeholder = loading ? `Loading ${noun}…`
    : failed ? `Unable to load ${noun}`
    : options?.size === 0 && !loadMore ? `No ${noun} available`
    : isRepo ? 'Select a repository' : 'Select a branch';

  return (
    <BumbleCDNativeSelect
      name={field.name}
      label={field.label}
      description={isRepo ? 'Repository to build from this connection.' : 'Branch to deploy from this repository.'}
      required
      value={value}
      onChange={(event) => {
        if (event.currentTarget.value === loadMoreValue) {
          event.stopPropagation();
          loadMore?.();
          return;
        }
        onChange(event.currentTarget.value);
      }}
      disabled={field.disabled || loading || (!options?.size && !loadMore)}
      aria-busy={loading}
      rightSection={loading && <BumbleCDLoader size="xs" role="status" aria-label={`Loading ${noun}`} />}
      error={failed ? `Could not load ${noun} from the Git provider.` : field.errors[0]}
    >
      <option value="" disabled>{placeholder}</option>
      {value && !options?.has(value) && <option value={value}>{value}</option>}
      {options && Array.from(options.values(), (item) => (
        <option key={item.value} value={item.value}>{item.label}</option>
      ))}
      {loadMore && <option value={loadMoreValue}>{failed ? `Retry loading ${noun}` : 'Load more'}</option>}
    </BumbleCDNativeSelect>
  );
}
