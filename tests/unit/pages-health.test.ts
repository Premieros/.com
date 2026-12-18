import { afterEach, expect, it, vi } from 'vitest';
import { onRequest } from '../../functions/api/health';
const url = 'https://example.test/api/health';
const env = { PREMIER_HEALTH_TOKEN: 'non-production-test-token-00000000', SUPABASE_PUBLISHABLE_KEY: 'synthetic' };
afterEach(() => vi.unstubAllGlobals());

it('serves a no-store edge liveness response without calling any dependencies', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const res = await onRequest({ request: new Request(url), env: {} });
  expect(await res.json()).toEqual({ status: 'ok', scope: 'pages' });
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(fetch).not.toHaveBeenCalled();
});
it('does not expose or trigger an auth probe without the health token', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const res = await onRequest({ request: new Request(url + '?check=auth'), env });
  expect(res.status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});
it('returns degraded when the auth service fails without exposing its response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('private details', { status: 502 })));
  const res = await onRequest({ request: new Request(url + '?check=auth', { headers: { Authorization: 'Bearer ' + env.PREMIER_HEALTH_TOKEN } }), env });
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ status: 'degraded', scope: 'auth' });
});
