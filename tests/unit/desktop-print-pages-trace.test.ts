// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../functions/api/desktop-print/[action]';

const token = 'header.payload.signature';
const body = JSON.stringify({
  branchId: '11111111-1111-4111-8111-111111111111',
  deviceId: '22222222-2222-4222-8222-222222222222',
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('desktop print Pages trace contract', () => {
  it('returns a trace id and records receipt and Supabase status without request data', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ authorized: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const request = new Request('https://premieros.pages.dev/api/desktop-print/context', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body,
    });

    const result = await onRequest({ request, params: { action: 'context' } });
    const traceId = result.headers.get('X-Print-Trace-Id');
    expect(result.status).toBe(200);
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(await result.json()).toMatchObject({ authorized: true, traceId });
    const entries = log.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(entries.map((entry) => entry.event)).toEqual(['request_received', 'supabase_request_started', 'supabase_response']);
    expect(entries.every((entry) => entry.traceId === traceId)).toBe(true);
    expect(JSON.stringify(entries)).not.toContain(token);
    expect(JSON.stringify(entries)).not.toContain(body);
    expect(fetchMock).toHaveBeenCalledOnce();
  });


  it('routes manual handoff through the audited RPC without requiring a device ID', async () => {
    let target = '';
    let body = '';
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      target = String(url);
      body = String(init?.body || '');
      return new Response(JSON.stringify({ success: true, station: 'kitchen' }), { status: 200 });
    }));
    const result = await onRequest({
      request: new Request('https://premieros.pages.dev/api/desktop-print/manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId: '11111111-1111-4111-8111-111111111111', ticketId: '33333333-3333-4333-8333-333333333333' }),
      }),
      params: { action: 'manual' },
    });
    expect(target).toContain('/rpc/desktop_print_handoff_manual');
    expect(JSON.parse(body)).toEqual({
      p_branch_id: '11111111-1111-4111-8111-111111111111',
      p_ticket_id: '33333333-3333-4333-8333-333333333333',
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ success: true, traceId: result.headers.get('X-Print-Trace-Id') });
  });

  it('distinguishes a Supabase timeout from an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')));
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const timedOut = await onRequest({
      request: new Request('https://premieros.pages.dev/api/desktop-print/context', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body,
      }),
      params: { action: 'context' },
    });
    expect(timedOut.status).toBe(502);
    expect(await timedOut.json()).toMatchObject({ error: 'DESKTOP_PRINT_SUPABASE_TIMEOUT' });
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)).event)).toContain('supabase_timeout');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: '42501', message: 'private detail' }), { status: 403 })));
    const denied = await onRequest({
      request: new Request('https://premieros.pages.dev/api/desktop-print/context', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body,
      }),
      params: { action: 'context' },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: 'DESKTOP_PRINT_NOT_AUTHORIZED' });
    expect(denied.headers.get('X-Print-Trace-Id')).toMatch(/^[0-9a-f-]{36}$/i);
    const entries = log.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(entries.some((entry) => entry.event === 'supabase_http_error' && entry.status === 403 && entry.code === '42501')).toBe(true);
    expect(JSON.stringify(entries)).not.toContain('private detail');
    expect(JSON.stringify(entries)).not.toContain(token);
  });
});
