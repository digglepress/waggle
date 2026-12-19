import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchRoutes } from 'react-router-dom';

import { loadPage, routes } from './router';

afterEach(() => { vi.unstubAllGlobals(); });

const app = '/apps/4/';

describe('browser routes', () => {
  const paths = [
    '/', '/login/', '/setup/', '/password/change/', '/apps/', '/cluster/', '/servers/',
    '/servers/add/', '/servers/22/', '/keys/', '/keys/add/', '/audit/', '/upgrade/', '/team/',
    '/apps/notifications/', '/apps/integrations/', '/apps/git-integrations/github/setup/',
    '/apps/connections/new/registry/', '/apps/connections/7/edit/', '/apps/backup-storage/new/',
    '/apps/backup-storage/7/edit/', '/apps/projects/new/', '/apps/projects/5/',
    '/apps/projects/5/environments/new/', '/apps/environments/8/', '/apps/environments/8/new/',
    '/apps/environments/8/new/git/', '/apps/environments/8/new/registry/',
    '/apps/environments/8/new/databases/postgres/', app,
    ...['edit', 'webhooks', 'delete', 'domains', 'domains/2', 'variables', 'volumes', 'health-checks',
      'history', 'deployments/9', 'logs', 'containers', 'terminal', 'files', 'backups'].map(path => app + path + '/'),
  ];
  it.each(paths)('matches %s with a page component', path => {
    const match = matchRoutes(routes, path)?.at(-1);
    expect(match).toBeDefined();
    expect(match?.route.path).not.toBe('*');
    expect(match?.route.element || match?.route.Component).toBeTruthy();
  });

  it.each(['/apps/4/logs/stream/', '/apps/4/terminal/execute/', '/apps/4/backups/7/download/',
    '/apps/connections/git/github/callback/', '/api/ui/v1/cluster/', '/logout/'])(
    'leaves %s to the server', path => {
      expect(matchRoutes(routes, path)?.at(-1)?.route.path).toBe('*');
    },
  );

  it('extracts nested service and deployment identifiers', () => {
    const match = matchRoutes(routes, app + 'deployments/12/?q=logs')?.at(-1);
    expect(match?.params).toEqual({ serviceId: '4', jobId: '12' });
  });

  it('selects the integrations group for an S3 edit deep link', () => {
    const matches = matchRoutes(routes, '/apps/backup-storage/1/edit/');
    expect(matches?.map(match => match.route.handle)).toContain('/apps/integrations/');
  });
});

describe('page loader', () => {
  const request = new Request('http://localhost/apps/projects/1/?q=test');
  const load = () => loadPage({ request });
  it('uses session credentials and forwards the router cancellation signal', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({
      screen: 'project', csrf: 'masked-token', id: 1, username: 'me', staff: true, superuser: false,
      version: 'dev', login: '/login/', logout: '/logout/',
    }));
    vi.stubGlobal('fetch', fetch);
    expect(await load()).toMatchObject({ id: 1 });
    expect(fetch).toHaveBeenCalledWith(request.url, {
      credentials: 'same-origin', signal: request.signal, headers: { Accept: 'application/vnd.bumblecd.page+json' },
    });
  });

  it.each([403, 404, 500])('passes through HTTP %i errors without parsing an HTML page', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('denied', { status })));
    await expect(load()).rejects.toHaveProperty('status', status);
  });

  it('redirects an expired session to the login document', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ redirected: true, url: 'http://localhost/login/?next=/apps/' }));
    const result = await load();
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).headers.get('Location')).toBe('http://localhost/login/?next=/apps/');
  });

  it('rejects incomplete metadata', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ screen: 'project' })));
    await expect(load()).rejects.toHaveProperty('name', 'ZodError');
  });
});
