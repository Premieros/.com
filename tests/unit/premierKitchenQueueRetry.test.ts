import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendOrderToKitchen } from '@/features/pos/services/kitchen';
import type { KitchenSendItem } from '@/features/pos/types';

const mocks = vi.hoisted(() => ({
  kitchenRpc: vi.fn(),
  queueRpc: vi.fn(),
  localPrint: vi.fn(),
  browserPrint: vi.fn(),
}));

vi.mock('@/api/rpc', () => ({ rpc: mocks.kitchenRpc }));
vi.mock('@/api', () => ({ supabase: { rpc: mocks.queueRpc }, shifts: {}, pos: {} }));
vi.mock('@/features/pos/services/printMode', () => ({
  isCloudPrintConfiguredForBranch: () => true,
}));
vi.mock('@/features/pos/services/browserPrint', () => ({
  openBrowserPrintDocument: mocks.browserPrint,
}));
vi.mock('@/features/pos/services/localPrintAgent', async (original) => ({
  ...await original<typeof import('@/features/pos/services/localPrintAgent')>(),
  printKitchenStationsLocally: mocks.localPrint,
}));

const item: KitchenSendItem = {
  send_id: 'fixture-send', order_item_id: 'fixture-line', product_id: 'fixture-product',
  product_name: 'Fixture item', unit_name: 'piece', station_code: 'kitchen', quantity: 1,
  current_quantity: 1, unit_price: 20, discount_amount: 0, bonus_quantity: 0, total: 20,
  notes: null,
};
const request = { p_order_id: 'fixture-order', p_branch_id: 'fixture-branch' };
const sendResponse = (sent: KitchenSendItem[]) => ({
  data: { success: true, order_number: 'FIXTURE-ORDER', sent },
});

describe('Premier automatic kitchen queue', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('reuses the queue key after a lost acknowledgement and uses a new key for an added quantity', async () => {
    vi.useFakeTimers();
    mocks.kitchenRpc.mockResolvedValueOnce(sendResponse([item]))
      .mockResolvedValueOnce(sendResponse([]))
      .mockResolvedValueOnce(sendResponse([{ ...item, current_quantity: 2 }]));

    const persistedKeys = new Set<string>();
    mocks.queueRpc.mockImplementation(async (_rpc: string, { p_idempotency_key }: { p_idempotency_key: string }) => {
      const firstAttempt = persistedKeys.size === 0;
      persistedKeys.add(p_idempotency_key);
      return firstAttempt ? { error: { message: 'Fixture lost acknowledgement' } } : { data: { success: true } };
    });

    const first = sendOrderToKitchen(request);
    await vi.runAllTimersAsync();
    expect(await first).toMatchObject({ dispatch: { status: 'complete', stations: [{ state: 'queued' }] } });
    const firstKey = 'kitchen:kitchen:fixture-send:1';
    expect([...persistedKeys]).toEqual([firstKey]);

    expect(await sendOrderToKitchen(request)).toMatchObject({ sent: [], items_sent_count: 0 });
    expect(mocks.queueRpc).toHaveBeenCalledTimes(2);

    expect(await sendOrderToKitchen(request)).toMatchObject({ dispatch: { status: 'complete' } });
    const nextKey = 'kitchen:kitchen:fixture-send:2';
    expect(mocks.queueRpc.mock.calls.map(([rpc, params]) => [rpc, params.p_idempotency_key])).toEqual([
      ['enqueue_cloud_kitchen_print', firstKey],
      ['enqueue_cloud_kitchen_print', firstKey],
      ['enqueue_cloud_kitchen_print', nextKey],
    ]);
    expect([...persistedKeys]).toEqual([firstKey, nextKey]);
    expect(mocks.localPrint).not.toHaveBeenCalled();
    expect(mocks.browserPrint).not.toHaveBeenCalled();
  });
});
