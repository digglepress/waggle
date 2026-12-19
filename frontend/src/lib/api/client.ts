import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';

const errorSchema = z.object({ error: z.string().optional(), detail: z.string().optional(),
  errors: z.record(z.string(), z.array(z.object({ message: z.string() }))).optional() });

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

function errorMessage(body: unknown, status: number) {
  const problem = errorSchema.safeParse(body);
  if (problem.success) {
    const detail = problem.data.error ?? problem.data.detail
      ?? Object.values(problem.data.errors ?? {}).flat()[0]?.message;
    if (detail) return detail;
  }
  if (status === 401) return 'Your session has expired. Sign in again to continue.';
  if (status === 403) return 'You do not have access to this resource.';
  if (status === 404) return 'This resource could not be found.';
  return 'BumbleCD could not complete the request (' + status + ').';
}

export async function request<T>(
  path: string, schema: z.ZodType<T>, signal?: AbortSignal, mutation?: { body: unknown; csrf: string; method?: 'PATCH' | 'DELETE' },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/ui/v1/' + path, {
      signal,
      credentials: 'same-origin',
      method: mutation ? mutation.method ?? 'POST' : 'GET',
      headers: mutation
        ? { 'Content-Type': 'application/json', 'X-CSRFToken': mutation.csrf }
        : undefined,
      body: mutation ? JSON.stringify(mutation.body) : undefined,
    });
  } catch (caught) {
    if (signal?.aborted) throw caught;
    throw new ApiError('BumbleCD could not reach the control plane. Check your connection and try again.', 0);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = Array.isArray(body) && typeof body[0] === 'string' ? body[0] : errorMessage(body, response.status);
    throw new ApiError(message, response.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError('The control plane returned data BumbleCD could not read.', response.status);
  return parsed.data;
}

export type ResourceResult<T> = {
  data?: T;
  error?: ApiError;
  loading: boolean;
  refreshing: boolean;
  reload: () => void;
};

export function useResource<T>(path: string, schema: z.ZodType<T>): ResourceResult<T> {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<Omit<ResourceResult<T>, 'reload'>>({ loading: true, refreshing: false });
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const changed = lastPath.current !== path;
    lastPath.current = path;
    setResult((previous) => changed || previous.data === undefined
      ? { loading: true, refreshing: false }
      : { ...previous, loading: false, refreshing: true, error: undefined });
    request(path, schema, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ data, loading: false, refreshing: false });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setResult((previous) => ({
          data: previous.data,
          error: error instanceof ApiError ? error : new ApiError('Unable to load this page.', 0),
          loading: false,
          refreshing: false,
        }));
      },
    );
    return () => controller.abort();
  }, [path, schema, version]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { ...result, reload };
}

export function errorDescription(error: ApiError | undefined) {
  if (!error) return undefined;
  if (error.status === 401) return 'Your session expired. Sign in again to continue.';
  if (error.status === 403) return 'Your account does not have permission to view this resource.';
  if (error.status === 404) return 'The resource may have been deleted, or it may never have existed.';
  return error.message;
}
