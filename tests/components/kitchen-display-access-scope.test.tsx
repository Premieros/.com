import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { KitchenDisplayPage } from '@/features/inventory/pages/KitchenDisplayPage';

const state = vi.hoisted(() => ({
  userId: 'cook-a',
  branchId: 'branch-a' as string | null,
  canView: true,
  lang: 'en',
  rpc: vi.fn(),
  context: vi.fn(async () => ({ data: [], error: null })),
}));

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: state.userId } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: state.lang }) }));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'branch-a', name: 'Pilot Branch' }] }),
}));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => state.branchId }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (permission: string) => state.canView && permission === 'pos.kds_view' }));
vi.mock('@/api', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('@/api/domains/catalog', () => ({
  catalog: {
    getKitchenDisplayQueue: (args: object) => state.rpc('get_kitchen_display_queue', args),
    getKitchenOrderContext: state.context,
  },
}));
vi.mock('@/features/pos/services/posRealtime', () => ({ subscribePosRealtime: () => () => {} }));
vi.mock('@/features/qr/useQrNotificationTone', () => ({
  useQrNotificationTone: () => ({ ready: true, unlock: async () => {} }),
}));
vi.mock('@/features/inventory/components/KitchenCompletedHistory', () => ({
  KitchenCompletedHistory: () => null,
}));

function ticket(number: string) {
  return { order_id: number, order_number: number, kitchen_status: 'sent', station: 'kit', items: [], elapsed_seconds: 0 };
}

beforeEach(() => {
  state.userId = 'cook-a';
  state.branchId = 'branch-a';
  state.canView = true;
  state.lang = 'en';
  state.rpc.mockReset();
  state.context.mockClear();
});

it('discards old branch and account cards even while newer reads are pending', async () => {
  type QueueResponse = { data: ReturnType<typeof ticket>[]; error: null };
  const pending = new Map<string, (response: QueueResponse) => void>();
  state.rpc.mockImplementation((name: string) => {
    if (name === 'get_kitchen_display_queue') return Promise.resolve({ data: null, error: { code: 'PGRST202' } });
    if (name === 'get_kitchen_queue') {
      if (state.branchId === 'branch-a') return Promise.resolve({ data: [ticket('old-branch')], error: null });
      return new Promise<QueueResponse>(resolve => pending.set(state.userId, resolve));
    }
    const data = name === 'get_kitchen_transfer_notices' ? { success: true, rows: [] } : [];
    return Promise.resolve({ data, error: null });
  });
  const { rerender } = render(<KitchenDisplayPage />);
  expect(await screen.findByText('#old-branch')).toBeTruthy();

  state.branchId = 'branch-b';
  rerender(<KitchenDisplayPage />);
  expect(screen.queryByText('#old-branch')).toBeNull();
  await waitFor(() => expect(pending.has('cook-a')).toBe(true));

  state.userId = 'cook-b';
  rerender(<KitchenDisplayPage />);
  await waitFor(() => expect(pending.has('cook-b')).toBe(true));
  await act(async () => {
    pending.get('cook-a')?.({ data: [ticket('old-account')], error: null });
    pending.get('cook-b')?.({ data: [ticket('current-account')], error: null });
  });
  expect(screen.queryByText('#old-account')).toBeNull();
  expect(screen.getByText('#current-account')).toBeTruthy();

  state.canView = false;
  rerender(<KitchenDisplayPage />);
  expect(screen.queryByText('#current-account')).toBeNull();
});

it('labels later sends by their recorded send time and hides the old station while switching', async () => {
  const first = '2026-12-03T10:00:00Z';
  const line = (product_name: string, sent_at: string | null) => ({
    order_item_id: product_name, product_name, sent_at, quantity: 1, modifiers: null, notes: null,
  });
  let resolveStation: ((value: { data: unknown[]; error: null }) => void) | undefined;
  state.rpc.mockImplementation((name: string, params: { p_station?: string }) => {
    if (name === 'get_my_kitchen_stations') {
      return Promise.resolve({ data: [
        { code: 'kit', name_en: 'Hot kitchen', name_ar: 'المطبخ الساخن', is_active: true },
        { code: 'bar', name_en: 'Bar', name_ar: 'البار', is_active: true },
      ], error: null });
    }
    if (name === 'get_kitchen_display_queue') return Promise.resolve({ data: null, error: { code: 'PGRST202' } });
    if (name === 'get_kitchen_queue') {
      if (params.p_station === 'bar') {
        return new Promise(resolve => { resolveStation = resolve; });
      }
      return Promise.resolve({ data: [{
        ...ticket('42'), created_at: first, items: [
          line('First item', first),
          {
            ...line('Fast addition', '2026-12-03T10:00:04Z'), quantity: 4,
            send_parts: [
              { sent_at: first, quantity: 1 },
              { sent_at: '2026-12-03T10:00:04Z', quantity: 3 },
            ],
          },
          line('Earlier transferred item', '2026-12-03T09:58:00Z'),
          line('Legacy item', null),
        ],
      }, {
        ...ticket('44'), created_at: '2026-12-03T10:00:02Z',
        items: [line('Between sends', '2026-12-03T10:00:02Z')],
      }], error: null });
    }
    return Promise.resolve({ data: { success: true, rows: [] }, error: null });
  });

  const { rerender } = render(<KitchenDisplayPage />);
  expect(await screen.findAllByText('Fast addition')).toHaveLength(2);
  expect(screen.getByText('Branch: Pilot Branch')).toBeVisible();
  expect(screen.getAllByText('Station: Hot kitchen')).toHaveLength(4);
  expect(screen.getAllByText('Later send')).toHaveLength(1);
  const cards = screen.getAllByTestId('kds-send-card');
  expect(cards.map(card => card.querySelector('li')?.textContent)).toEqual([
    expect.stringContaining('Earlier transferred item'),
    expect.stringContaining('First item'),
    expect.stringContaining('Between sends'),
    expect.stringContaining('Fast addition'),
  ]);
  expect(cards[3]).toHaveTextContent('Later send');
  expect(cards[3]).toHaveTextContent('×3');
  expect(cards[1]).toHaveTextContent('Fast addition×1');
  expect(cards[3]).not.toHaveTextContent('First item');
  fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
  expect(screen.getByTestId('kitchen-display')).toHaveClass('kds-expanded');
  expect(screen.getByRole('button', { name: 'Exit full screen' })).toHaveFocus();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByTestId('kitchen-display')).not.toHaveClass('kds-expanded');
  expect(screen.queryByRole('button', { name: 'Start Cooking' })).not.toBeInTheDocument();

  state.lang = 'ar';
  rerender(<KitchenDisplayPage />);
  expect(screen.getAllByText('المحطة: المطبخ الساخن')).toHaveLength(4);
  expect(screen.getByText('إرسال لاحق')).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'محطة المطبخ' }), { target: { value: 'bar' } });
  expect(screen.queryByText('Fast addition')).not.toBeInTheDocument();
  await waitFor(() => expect(resolveStation).toBeDefined());
  expect(screen.getByRole('status', { name: 'جارٍ تحميل طلبات المطبخ' })).toBeVisible();
  expect(screen.queryByText('لا توجد طلبات نشطة ضمن المحطات المسموح بها')).not.toBeInTheDocument();
  await act(async () => resolveStation?.({ data: [{ ...ticket('43'), station: 'bar' }], error: null }));
  expect(screen.getByText('#43')).toBeVisible();
  expect(screen.getByText('المحطة: البار')).toBeVisible();
});

it('reads the queue and card labels together with no additional order context lookup', async () => {
  state.rpc.mockImplementation(async (name: string) => {
    if (name === 'get_kitchen_display_queue') {
      return {
        data: [{
          ...ticket('51'),
          display_context: { table_name: 'Window', operator_name: 'Pilot Operator', order_type: 'delivery' },
        }],
        error: null,
      };
    }
    return { data: name === 'get_kitchen_transfer_notices' ? { success: true, rows: [] } : [], error: null };
  });

  render(<KitchenDisplayPage />);
  expect(await screen.findByText('#51')).toBeVisible();
  expect(screen.getByText('Delivery')).toBeVisible();
  expect(screen.getByText('User: Pilot Operator')).toBeVisible();
  expect(state.rpc).toHaveBeenCalledWith('get_kitchen_display_queue', { p_branch_id: 'branch-a', p_station: null });
  expect(state.rpc.mock.calls.some(([name]) => name === 'get_kitchen_queue')).toBe(false);
  expect(state.context).not.toHaveBeenCalled();
});


it('shows a genuine new kitchen send even with the bell muted and never advertises an old transfer or restored ticket', async () => {
  const firstRead = Date.now();
  const oldSent = new Date(firstRead - 60_000).toISOString();
  const freshSent = new Date(firstRead + 60_000).toISOString();
  const line = (id: string, sent_at: string) => ({ order_item_id: id, product_name: id, sent_at, quantity: 1, modifiers: null, notes: null });
  const old = { ...ticket('old'), created_at: oldSent, items: [line('Old food', oldSent)] };
  const fresh = { ...ticket('new'), created_at: freshSent, items: [line('New food', freshSent)] };
  const transferred = { ...ticket('transfer'), created_at: oldSent, items: [line('Cloned old food', oldSent)] };
  let tickets = [old];
  state.rpc.mockImplementation(async (name: string) => {
    if (name === 'get_kitchen_display_queue') return { data: tickets.map(t => ({ ...t, display_context: {} })), error: null };
    return { data: name === 'get_kitchen_transfer_notices' ? { success: true, rows: [] } : [], error: null };
  });
  const view = render(<KitchenDisplayPage />);
  expect(await screen.findByText('Old food')).toBeVisible();
  expect(screen.queryByTestId('kds-new-send-notice')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
  tickets = [old, fresh];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('New food')).toBeVisible();
  expect(screen.getByTestId('kds-new-send-notice')).toHaveTextContent('New kitchen send received');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss arrival notice' }));
  expect(screen.queryByTestId('kds-new-send-notice')).toBeNull();
  tickets = [old, fresh, transferred];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Cloned old food')).toBeVisible();
  expect(screen.queryByTestId('kds-new-send-notice')).toBeNull();
  tickets = [old, fresh];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.queryByText('Cloned old food')).toBeNull());
  expect(screen.queryByTestId('kds-new-send-notice')).toBeNull();
  // A new authorization context starts with a baseline, not a false arrival.
  state.branchId = 'branch-b';
  view.rerender(<KitchenDisplayPage />);
  expect(screen.queryByTestId('kds-new-send-notice')).toBeNull();
  expect(await screen.findByText('New food')).toBeVisible();
  expect(screen.queryByTestId('kds-new-send-notice')).toBeNull();
});

it('does not let a delayed supplemental transfer notice overwrite a fresher same-station response', async () => {
  const notice = (id: string, product_name: string) => ({
    event_id: id, created_at: '2026-12-03T10:00:00Z', product_name, quantity: 1,
    station: 'kit', split_bill: false, source_table: 'A', target_table: 'B', target_order_number: '42',
  });
  let finishOld: ((value: unknown) => void) | undefined;
  let noticeReads = 0;
  state.rpc.mockImplementation((name: string) => {
    if (name === 'get_kitchen_display_queue') return Promise.resolve({ data: [{ ...ticket('42'), display_context: {} }], error: null });
    if (name === 'get_kitchen_transfer_notices') {
      if (++noticeReads === 1) return new Promise(resolve => { finishOld = resolve; });
      return Promise.resolve({ data: { success: true, rows: [notice('new', 'Current transfer')] }, error: null });
    }
    return Promise.resolve({ data: [], error: null });
  });
  render(<KitchenDisplayPage />);
  expect(await screen.findByText('#42')).toBeVisible();
  await waitFor(() => expect(finishOld).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText(/Current transfer/)).toBeVisible();
  await act(async () => finishOld?.({ data: { success: true, rows: [notice('old', 'Stale transfer')] }, error: null }));
  expect(screen.queryByText(/Stale transfer/)).toBeNull();
  expect(screen.getByText(/Current transfer/)).toBeVisible();
});


it('retires a failed previous station while the newly selected station is loading', async () => {
  let resolveBar: ((value: unknown) => void) | undefined;
  state.rpc.mockImplementation((name: string, params: { p_station?: string }) => {
    if (name === 'get_my_kitchen_stations') return Promise.resolve({ data: [
      { code: 'bar', name_en: 'Bar', name_ar: 'البار', is_active: true },
    ], error: null });
    if (name === 'get_kitchen_display_queue') {
      if (params.p_station === 'bar') return new Promise(resolve => { resolveBar = resolve; });
      return Promise.resolve({ data: null, error: { message: 'KDS_QUEUE_FAILED' } });
    }
    return Promise.resolve({ data: { success: true, rows: [] }, error: null });
  });
  render(<KitchenDisplayPage />);
  expect(await screen.findByTestId('kds-load-error')).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'Kitchen station' }), { target: { value: 'bar' } });
  await waitFor(() => expect(resolveBar).toBeDefined());
  expect(screen.queryByTestId('kds-load-error')).toBeNull();
  expect(screen.getByRole('status', { name: 'Loading kitchen orders' })).toBeVisible();
  expect(screen.queryByText('No active orders in your allowed stations')).toBeNull();
  await act(async () => resolveBar?.({ data: [{ ...ticket('bar-order'), station: 'bar', display_context: {} }], error: null }));
  expect(screen.getByText('#bar-order')).toBeVisible();
});


it('shows an explicit unavailable state without branch/view access, and only says empty after a successful active read', async () => {
  state.canView = false;
  state.rpc.mockImplementation(async (name: string) => ({
    data: name === 'get_kitchen_transfer_notices' ? { success: true, rows: [] } : [], error: null,
  }));
  const mounted = render(<KitchenDisplayPage />);
  expect(await screen.findByTestId('kds-load-error')).toBeVisible();
  expect(screen.queryByRole('status', { name: 'Loading kitchen orders' })).toBeNull();
  expect(screen.queryByText('No active orders in your allowed stations')).toBeNull();
  expect(state.rpc).not.toHaveBeenCalled();

  state.canView = true;
  state.branchId = null;
  mounted.rerender(<KitchenDisplayPage />);
  expect(await screen.findByTestId('kds-load-error')).toBeVisible();
  expect(screen.queryByRole('status', { name: 'Loading kitchen orders' })).toBeNull();
  expect(screen.queryByText('No active orders in your allowed stations')).toBeNull();
  expect(state.rpc).not.toHaveBeenCalled();

  state.branchId = 'branch-a';
  mounted.rerender(<KitchenDisplayPage />);
  expect(await screen.findByText('No active orders in your allowed stations')).toBeVisible();
  expect(screen.queryByTestId('kds-load-error')).toBeNull();
  expect(screen.queryByRole('status', { name: 'Loading kitchen orders' })).toBeNull();
  expect(state.rpc).toHaveBeenCalledWith('get_kitchen_display_queue', { p_branch_id: 'branch-a', p_station: null });
});

it('starts a fresh A read after rapid A→B→A selection even while retired A and B requests remain unresolved', async () => {
  let firstKit: ((value: unknown) => void) | undefined;
  let firstBar: ((value: unknown) => void) | undefined;
  let kitReads = 0;
  state.rpc.mockImplementation((name: string, params: { p_station?: string }) => {
    if (name === 'get_my_kitchen_stations') return Promise.resolve({ data: [
      { code: 'kit', name_en: 'Hot kitchen', name_ar: 'المطبخ الساخن', is_active: true },
      { code: 'bar', name_en: 'Bar', name_ar: 'البار', is_active: true },
    ], error: null });
    if (name === 'get_kitchen_display_queue') {
      if (params.p_station === 'kit') {
        if (++kitReads === 1) return new Promise(resolve => { firstKit = resolve; });
        return Promise.resolve({ data: [{ ...ticket('fresh-kit'), display_context: {} }], error: null });
      }
      if (params.p_station === 'bar') return new Promise(resolve => { firstBar = resolve; });
      return Promise.resolve({ data: [{ ...ticket('all-baseline'), display_context: {} }], error: null });
    }
    return Promise.resolve({ data: { success: true, rows: [] }, error: null });
  });
  render(<KitchenDisplayPage />);
  expect(await screen.findByText('#all-baseline')).toBeVisible();
  const station = screen.getByRole('combobox', { name: 'Kitchen station' });
  fireEvent.change(station, { target: { value: 'kit' } });
  await waitFor(() => expect(firstKit).toBeDefined());
  fireEvent.change(station, { target: { value: 'bar' } });
  await waitFor(() => expect(firstBar).toBeDefined());
  fireEvent.change(station, { target: { value: 'kit' } });
  expect(await screen.findByText('#fresh-kit')).toBeVisible();
  expect(kitReads).toBe(2);
  await act(async () => {
    firstKit?.({ data: [{ ...ticket('retired-kit'), display_context: {} }], error: null });
    firstBar?.({ data: [{ ...ticket('retired-bar'), station: 'bar', display_context: {} }], error: null });
  });
  expect(screen.getByText('#fresh-kit')).toBeVisible();
  expect(screen.queryByText('#retired-kit')).toBeNull();
  expect(screen.queryByText('#retired-bar')).toBeNull();
  expect(kitReads).toBe(2);
});


it('keeps one in-flight queue request for the same station and coalesces repeated refreshes into one follow-up', async () => {
  const finishes: Array<(value: unknown) => void> = [];
  state.rpc.mockImplementation((name: string) => {
    if (name === 'get_kitchen_display_queue') return new Promise(resolve => finishes.push(resolve));
    return Promise.resolve({ data: name === 'get_kitchen_transfer_notices' ? { success: true, rows: [] } : [], error: null });
  });
  render(<KitchenDisplayPage />);
  await waitFor(() => expect(finishes).toHaveLength(1));
  const refresh = screen.getByRole('button', { name: 'Refresh' });
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(finishes).toHaveLength(1);
  await act(async () => finishes[0]({ data: [{ ...ticket('first'), display_context: {} }], error: null }));
  await waitFor(() => expect(finishes).toHaveLength(2));
  await act(async () => finishes[1]({ data: [{ ...ticket('latest'), display_context: {} }], error: null }));
  expect(screen.getByText('#latest')).toBeVisible();
  expect(screen.queryByText('#first')).toBeNull();
  expect(finishes).toHaveLength(2);
});


it('does not run the coalesced follow-up after leaving the kitchen screen', async () => {
  const finishes: Array<(value: unknown) => void> = [];
  state.rpc.mockImplementation((name: string) => {
    if (name === 'get_kitchen_display_queue') return new Promise(resolve => finishes.push(resolve));
    return Promise.resolve({ data: [], error: null });
  });
  const mounted = render(<KitchenDisplayPage />);
  await waitFor(() => expect(finishes).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  mounted.unmount();
  await act(async () => finishes[0]({ data: [{ ...ticket('retired'), display_context: {} }], error: null }));
  expect(finishes).toHaveLength(1);
});
