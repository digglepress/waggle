import { useEffect, useState } from 'react';
import { z } from 'zod';

const errorSchema = z.object({ error: z.string().optional(), detail: z.string().optional(),
  errors: z.record(z.string(), z.array(z.object({ message: z.string() }))).optional() });

export async function request<T>(
  path: string, schema: z.ZodType<T>, signal?: AbortSignal, mutation?: { body: unknown; csrf: string },
): Promise<T> {
  const response = await fetch('/api/ui/v1/' + path, {
    signal,
    credentials: 'same-origin',
    method: mutation ? 'POST' : 'GET',
    headers: mutation
      ? { 'Content-Type': 'application/json', 'X-CSRFToken': mutation.csrf }
      : undefined,
    body: mutation ? JSON.stringify(mutation.body) : undefined,
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const problem = errorSchema.safeParse(body);
    throw new Error((problem.success && (problem.data.error ?? problem.data.detail ?? Object.values(problem.data.errors ?? {}).flat()[0]?.message))
      || 'Waggle could not complete the request (' + response.status + ').');
  }
  return schema.parse(body);
}

export function useResource<T>(path: string, schema: z.ZodType<T>) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    request(path, schema, controller.signal).then(
      (data) => setResult({ data }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ error: error instanceof Error ? error.message : 'Unable to load this page.' });
        }
      },
    );
    return () => controller.abort();
  }, [path, schema]);
  return result;
}
