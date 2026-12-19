import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { request } from '@/lib/api/client';
import { BumbleCDAlert, BumbleCDButton, BumbleCDFileInput, BumbleCDGroup, BumbleCDProgress, BumbleCDStack, BumbleCDText } from '@/ui';

type Props = { path: string; csrf: string; bucket: string; prefix: string; done: () => void };
const message = z.object({ message: z.string() });
const partSchema = z.object({ etag: z.string() });

export default function Transfer({ path, csrf, bucket, prefix, done }: Props) {
  const [file, choose] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<number>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function send() {
    if (!file || !bucket || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const item = { bucket, key: prefix + file.name };
    let handle = '';
    setProgress(0);
    setError('');
    try {
      const started = await request(path, z.object({ handle: z.string() }), undefined, { csrf, body: { action: 'start', ...item } });
      handle = started.handle;
      const tags: string[] = [];
      const size = 8 * 1024 * 1024;
      for (let i = 0; i < Math.max(file.size, 1); i += size) {
        signal.throwIfAborted();
        const body = new FormData();
        for (const [key, value] of Object.entries({ ...item, handle, part: String(tags.length + 1), action: 'part' })) body.set(key, value);
        body.set('file', file.slice(i, i + size), 'chunk');
        const res = await fetch('/api/ui/v1/' + path, { signal, method: 'POST', body, headers: { 'X-CSRFToken': csrf } });
        if (!res.ok) throw new Error('Could not upload this part.');
        tags.push(partSchema.parse(await res.json()).etag);
        setProgress(Math.min(99, Math.round((i + size) / Math.max(1, file.size) * 100)));
      }
      signal.throwIfAborted();
      await request(path, message, signal, { csrf, body: { ...item, action: 'finish', handle, parts: JSON.stringify(tags) } });
      choose(null);
      done();
    } catch (e) {
      if (handle) await request(path, message, undefined, { csrf, body: { ...item, action: 'cancel', handle } }).catch(() => undefined);
      setError(signal.aborted ? 'Upload cancelled.' : e instanceof Error ? e.message : 'Upload failed.');
    } finally {
      active.current = null;
      setProgress(undefined);
    }
  }

  return <BumbleCDStack gap="sm" onDragOver={e => e.preventDefault()} onDrop={e => {
    e.preventDefault();
    if (!active.current) choose(e.dataTransfer.files[0] ?? null);
  }}>
    <BumbleCDFileInput label="Drop a file here or click to browse" description="An existing object at this path will be replaced."
      value={file} disabled={progress !== undefined} onChange={choose} clearable />
    {file && <BumbleCDText size="sm">{bucket} / {prefix + file.name}</BumbleCDText>}
    {error && <BumbleCDAlert color="red">{error}</BumbleCDAlert>}
    {progress !== undefined && <BumbleCDProgress value={progress} aria-label="Upload progress" />}
    <BumbleCDGroup>{progress === undefined
      ? <BumbleCDButton disabled={!file || !bucket} onClick={() => void send()}>Upload file</BumbleCDButton>
      : <BumbleCDButton variant="default" onClick={() => active.current?.abort()}>Cancel upload</BumbleCDButton>}
    </BumbleCDGroup>
  </BumbleCDStack>;
}
