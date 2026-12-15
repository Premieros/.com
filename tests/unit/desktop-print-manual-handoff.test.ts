// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('@/api', () => ({ supabase: { auth: { getSession: session.getSession } } }));

import { handoffDesktopPrintJob } from '@/features/pos/services/desktopPrint';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  session.getSession.mockReset();
});

describe('manual print handoff', () => {
  it('sends the authenticated branch and ticket to the traced Pages route', async () => {
    session.getSession.mockResolvedValue({ data: { session: { access_token: 'header.payload.signature' } }, error: null });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true, station: 'kitchen', printerName: 'XP-80', paperWidthMm: 80,
      payload: { template: { version: 1, kind: 'kitchen', isAr: true, paperWidthMm: 80, storeName: '', storeSubtitle: '', title: 'تذكرة المطبخ', station: 'kitchen', meta: [], itemsHeading: 'الأصناف', items: [] } },
    }), { status: 200, headers: { 'content-type': 'application/json', 'X-Print-Trace-Id': 'trace-1' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await handoffDesktopPrintJob('branch-1', 'ticket-1');
    expect(result).toMatchObject({ success: true, station: 'kitchen', printerName: 'XP-80', traceId: 'trace-1' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/desktop-print/manual');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer header.payload.signature', 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({ branchId: 'branch-1', ticketId: 'ticket-1' });
  });

  it('does not open another manual attempt when the handoff result is uncertain', async () => {
    session.getSession.mockResolvedValue({ data: { session: { access_token: 'header.payload.signature' } }, error: null });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network unavailable')));
    expect(await handoffDesktopPrintJob('branch-1', 'ticket-1')).toEqual({
      success: false, error: 'MANUAL_HANDOFF_RESULT_UNKNOWN',
    });
  });
});
