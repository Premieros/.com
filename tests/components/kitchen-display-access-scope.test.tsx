import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { KitchenDisplayPage } from '@/features/inventory/pages/KitchenDisplayPage';

const state = vi.hoisted(() => ({
  userId: 'cook-a',
  branchId: 'branch-a',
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
