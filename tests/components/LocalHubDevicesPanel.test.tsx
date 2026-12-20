import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalHubDevicesPanel } from '@/features/admin/components/LocalHubDevicesPanel';

const fingerprint = 'a'.repeat(64);
const pending = { requestId: 'pairing_001', kind: 'hub', userId: 'manager_001', fingerprint,
  requestedAt: 1797768000000, expiresAt: 1797768900000, state: 'pending', decidedBy: null };
const props = { branchId: 'branch_001', branchName: 'La Grill', userId: 'manager_001', accessToken: 'header.payload.signature', isAr: true };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const snapshot = (pairings: unknown[] = []) => ({ status: { registered: false }, pairings });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Local Hub device management panel', () => {
  it('keeps approval explicit, verifies fingerprint, and displays approved not registered', async () => {
    let approved = false;
    const mocked = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/admin/decide')) {
        approved = true;
        expect(JSON.parse(String(init.body))).toEqual({ branchId: 'branch_001', requestId: 'pairing_001', fingerprint, decision: 'approve' });
        return json({ requestId: 'pairing_001', state: 'approved' });
      }
      return json(snapshot([{ ...pending, state: approved ? 'approved' : 'pending' }]));
    });
    vi.stubGlobal('fetch', mocked);
    render(<LocalHubDevicesPanel {...props} />);
    await screen.findByText('بانتظار الموافقة');
    expect(mocked.mock.calls[0][0]).toBe('/api/local-hub/v1/admin/status');
    expect(mocked.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + props.accessToken }, body: JSON.stringify({ branchId: props.branchId }) });
    fireEvent.click(screen.getByRole('button', { name: 'موافقة' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(fingerprint)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'تأكيد الموافقة' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'تأكيد الموافقة' }));
    await screen.findByText('موافق عليه — ينتظر الجهاز');
    expect(screen.getByText('لم يكتمل تسجيل خادم')).toBeVisible();
    expect(mocked.mock.calls.filter(([url]) => url.endsWith('/admin/decide'))).toHaveLength(1);
  });

  it('unknown mutation outcome is never presented as approved or retried', async () => {
    const mocked = vi.fn(async (url: string) => url.endsWith('/admin/decide') ?
      json({ error: 'LOCAL_HUB_RESULT_UNCONFIRMED' }, 503) : json(snapshot([pending])));
    vi.stubGlobal('fetch', mocked);
    render(<LocalHubDevicesPanel {...props} />);
    await screen.findByText('بانتظار الموافقة');
    fireEvent.click(screen.getByRole('button', { name: 'موافقة' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'تأكيد الموافقة' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذر تأكيد النتيجة');
    expect(screen.queryByText('موافق عليه — ينتظر الجهاز')).not.toBeInTheDocument();
    expect(mocked.mock.calls.filter(([url]) => url.endsWith('/admin/decide'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'تحديث القائمة' }));
    await screen.findByText('بانتظار الموافقة');
    expect(mocked.mock.calls.filter(([url]) => url.endsWith('/admin/decide'))).toHaveLength(1);
  });

  it('branch change closes old confirmation; no request without a current session', async () => {
    const mocked = vi.fn(async (_url: string, init: RequestInit) => json(snapshot(
      JSON.parse(String(init.body)).branchId === 'branch_001' ? [pending] : [])));
    vi.stubGlobal('fetch', mocked);
    const { rerender } = render(<LocalHubDevicesPanel {...props} />);
    await screen.findByText('بانتظار الموافقة');
    fireEvent.click(screen.getByRole('button', { name: 'موافقة' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    rerender(<LocalHubDevicesPanel {...props} branchId="branch_002" branchName="BUNKER" />);
    await screen.findByText('لا توجد طلبات ربط سارية.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(fingerprint)).not.toBeInTheDocument();
    rerender(<LocalHubDevicesPanel {...props} branchId="branch_002" accessToken={null} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'تحديث القائمة' })).toBeDisabled());
    expect(mocked.mock.calls).toHaveLength(2);
  });

  it('central revocation does not claim an offline device received it', async () => {
    let revoked = 0;
    const mocked = vi.fn(async (url: string) => {
      if (url.endsWith('/admin/revoke')) { revoked = 1; return json({ revoked: true, deliveryPending: true }); }
      return json({ status: { registered: true, hubId: 'hub_001', expiresAt: 1797768900000, leaseExpired: false,
        devices: [{ deviceId: 'device_001', userId: 'cashier_001', revoked }] }, pairings: [] });
    });
    vi.stubGlobal('fetch', mocked);
    render(<LocalHubDevicesPanel {...props} />);
    await screen.findByText('device_001');
    fireEvent.click(screen.getByRole('button', { name: 'إبطال التفويض' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'تأكيد إبطال التفويض' }));
    await screen.findByText('مبطل مركزيًا — وصول الإبطال غير مؤكد');
    expect(screen.getByText(/قد يظل الجهاز يعمل حتى يستلم قائمة الإبطال/)).toBeVisible();
  });
  it('terminal hub suspension needs explicit confirmation and does not claim delivery', async () => {
    let suspended = false;
    const mocked = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/admin/revoke')) {
        expect(JSON.parse(String(init.body))).toEqual({ branchId: 'branch_001', kind: 'hub', targetId: 'hub_001' });
        suspended = true;
        return json({ revoked: true, suspended: true, deliveryPending: true });
      }
      return json({ status: { registered: true, hubId: 'hub_001', expiresAt: 1797768900000,
        leaseExpired: false, suspended, suspendedAt: suspended ? 1797768000000 : null, devices: [] }, pairings: [] });
    });
    vi.stubGlobal('fetch', mocked);
    render(<LocalHubDevicesPanel {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'إيقاف خادم الفرع' }));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'تأكيد إيقاف الخادم' });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(confirm);
    await screen.findByText('موقوف مركزيًا — بانتظار الاستلام');
    expect(screen.queryByRole('button', { name: 'إيقاف خادم الفرع' })).not.toBeInTheDocument();
    expect(mocked.mock.calls.filter(([url]) => url.endsWith('/admin/revoke'))).toHaveLength(1);
  });

  it('first link inspects the active branch, requires fingerprint confirmation, and approves only once', async () => {
    const code = 'A'.repeat(32);
    let linked = false;
    const mocked = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.branchId).toBe(props.branchId);
      if (url.endsWith('/admin/link/inspect')) {
        expect(body.code).toBe(code);
        return json({ branchId: props.branchId, fingerprint, expiresAt: Date.now() + 600000 });
      }
      if (url.endsWith('/admin/link/approve')) {
        expect(body).toEqual({ branchId: props.branchId, code, fingerprint });
        linked = true;
        return json({ approved: true, hubId: 'hub_001', deliveryPending: true });
      }
      return json(linked ? { status: { registered: true, hubId: 'hub_001', expiresAt: Date.now() + 600000, leaseExpired: false, suspended: false, devices: [] }, pairings: [] } : snapshot([]));
    });
    vi.stubGlobal('fetch', mocked);
    render(<LocalHubDevicesPanel {...props} />);
    fireEvent.change(await screen.findByLabelText('رمز الربط من Windows'), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'فحص طلب الربط' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(fingerprint)).toBeVisible();
    const confirm = within(dialog).getByRole('button', { name: 'اعتماد ربط الجهاز' });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(confirm);
    await screen.findByText('مسجل — التفويض ساري');
    expect(screen.queryByLabelText('رمز الربط من Windows')).not.toBeInTheDocument();
    expect(mocked.mock.calls.filter(([url]) => url.endsWith('/admin/link/approve'))).toHaveLength(1);
  });

  it('shows receipt confirmed only after a positive central device acknowledgement', async () => {
    let received = false;
    vi.stubGlobal('fetch', vi.fn(async () => json({ status: { registered: true, hubId: 'hub_001',
      expiresAt: 1797768900000, leaseExpired: false, suspended: true, suspendedAt: 1797768000000,
      suspensionReceived: received, suspensionReceivedAt: received ? 1797768001000 : null, devices: [] }, pairings: [] })));
    render(<LocalHubDevicesPanel {...props} />);
    await screen.findByText('موقوف مركزيًا — بانتظار الاستلام');
    received = true; fireEvent.click(screen.getByRole('button', { name: 'تحديث القائمة' }));
    await screen.findByText('موقوف مركزيًا — تم تأكيد الاستلام');
  });

});
