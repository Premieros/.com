import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePosOrder } from '@/features/pos/hooks/usePosOrderBase';
import type { Product } from '@/lib/types';

const { createOrder, updateOrder, send, show, t } = vi.hoisted(() => ({
  createOrder: vi.fn(),
  updateOrder: vi.fn(),
  send: vi.fn(),
  show: vi.fn(),
  t: (key: string) => key,
}));
vi.mock('@/api', () => ({
  supabase: { from: () => { const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null }) }; return query; } },
  floorPlan: { createOrder, updateOrder },
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'cashier' } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show }) }));
vi.mock('@/features/pos/services/kitchen', () => ({ sendOrderToKitchen: send }));

describe('POS kitchen send after a confirmed new order save', () => {
  it.each(['dine_in', 'takeaway', 'delivery', 'drive_thru'] as const)(
    'retries the same %s order after losing the kitchen response',
    async (orderType) => {
      vi.clearAllMocks();
      createOrder.mockResolvedValue({ data: { success: true, order_id: 'saved', order_number: 'ORDER-42' } });
      updateOrder.mockResolvedValue({ data: { success: true } });
      send.mockResolvedValueOnce({ success: false, error: 'KITCHEN_SEND_FAILED', detail: 'Timed out' });
      send.mockResolvedValueOnce({ success: true, sent: [], items_sent_count: 0 });
      const product = { id: 'water', name: 'Water', sale_price: 20 } as Product;
      const { result } = renderHook(() => usePosOrder({
        branchId: 'pilot', branchName: 'Pilot', orderId: null, customers: [],
        effSettings: null, activeShift: null, products: [product], stockMap: { water: 5 },
      }));
      const tableId = orderType === 'dine_in' ? 'table-1' : null;
      act(() => {
        result.current.setOrderType(orderType);
        result.current.setTableId(tableId);
        result.current.addToCart(product);
      });

      await act(async () => { expect(await result.current.sendToKitchen()).toBe(false); });
      expect(result.current.activeOrderId).toBe('saved');
      expect(result.current.activeOrderNumber).toBe('ORDER-42');
      expect(result.current.cart).toHaveLength(1);
      await act(async () => { expect(await result.current.sendToKitchen()).toBe(true); });
      expect(show).toHaveBeenLastCalledWith(
        'No new items were sent on this attempt. If the ticket is missing, check the kitchen screen and printer.',
        'info',
      );

      expect(createOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        p_branch_id: 'pilot', p_order_type: orderType, p_table_id: tableId,
      }));
      expect(updateOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        p_order_id: 'saved', p_order_type: orderType, p_table_id: tableId,
      }));
      expect(send.mock.calls).toEqual(Array.from({ length: 2 }, () => [{
        p_order_id: 'saved', p_sent_by: null, p_branch_id: 'pilot',
        branchName: 'Pilot', kitchenDesign: undefined,
      }]));
    },
  );
});

it('keeps the dispatch warning on an empty retry and hides it after changing branch', async () => {
  vi.clearAllMocks();
  createOrder.mockResolvedValue({ data: { success: true, order_id: 'saved', order_number: 'ORDER-42' } });
  updateOrder.mockResolvedValue({ data: { success: true } });
  const summary = { status: 'failed', stations: [], failed_stations: ['bar'], missing_station_items: 0 };
  send.mockResolvedValueOnce({ success: true, items_sent_count: 1, dispatch: summary });
  send.mockResolvedValueOnce({ success: true, sent: [], items_sent_count: 0 });
  const product = { id: 'water', name: 'Water', sale_price: 20 } as Product;
  const { result, rerender } = renderHook(({ branchId }) => usePosOrder({
    branchId, branchName: branchId, orderId: null, customers: [],
    effSettings: null, activeShift: null, products: [product], stockMap: { water: 5 },
  }), { initialProps: { branchId: 'pilot' } });
  act(() => result.current.addToCart(product));
  await act(async () => { expect(await result.current.sendToKitchen()).toBe(true); });
  expect(result.current.kitchenDispatch).toEqual(summary);

  await act(async () => { expect(await result.current.sendToKitchen()).toBe(true); });
  expect(result.current.kitchenDispatch).toEqual(summary);

  rerender({ branchId: 'other' });
  expect(result.current.kitchenDispatch).toBeNull();
});

it('keeps the confirmed station delta on zero-new replay and requests exactly one browser copy', async () => {
  vi.clearAllMocks();
  const browserPrint = await import('@/features/pos/services/browserPrint');
  const print = vi.spyOn(browserPrint, 'openBrowserPrintDocument').mockReturnValue(true);
  createOrder.mockResolvedValue({data:{success:true,order_id:'saved',order_number:'ORDER-42'}});
  updateOrder.mockResolvedValue({data:{success:true}});
  const prep = {send_id:'send-soup',order_item_id:'item-soup',product_id:'soup',product_name:'Soup',unit_name:null,station_code:'kitchen',quantity:1,unit_price:20,discount_amount:0,bonus_quantity:0,total:20,notes:null};
  const dispatch = {status:'failed',stations:[{station_code:'kitchen',item_count:1,state:'failed',detail:'EXPLICIT_PRINT_REQUIRED'}],failed_stations:['kitchen'],missing_station_items:0};
  send.mockResolvedValueOnce({success:true,sent:[prep],items_sent_count:1,dispatch});
  send.mockResolvedValue({success:true,sent:[],items_sent_count:0});
  const product = {id:'soup',name:'Soup',sale_price:20} as Product;
  const { result,rerender } = renderHook(({branchId}) => usePosOrder({
    branchId,branchName:branchId,orderId:null,customers:[],effSettings:{store_name:'Pilot',currency:'EGP',receipt_width_mm:80} as import('@/lib/types').Settings,
    activeShift:null,products:[product],stockMap:{soup:5},canPrintKitchen:true,
  }),{initialProps:{branchId:'pilot'}});
  try {
    act(()=>result.current.addToCart(product));
    await act(async()=>{expect(await result.current.sendToKitchen()).toBe(true);});
    expect(result.current.manualKitchenStations).toEqual(['kitchen']);expect(print).not.toHaveBeenCalled();
    await act(async()=>{expect(await result.current.sendToKitchen()).toBe(true);});
    expect(result.current.kitchenSentItems).toEqual([prep]);expect(result.current.manualKitchenStations).toEqual(['kitchen']);
    await act(async()=>{await Promise.all([result.current.printKitchenTicket('kitchen'),result.current.printKitchenTicket('kitchen')]);});
    expect(print).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Soup'),80);
    expect(result.current.manualKitchenStations).toEqual([]);
    await act(async()=>{expect(await result.current.sendToKitchen()).toBe(true);});
    await act(async()=>{await result.current.printKitchenTicket('kitchen');});
    expect(print).toHaveBeenCalledOnce();
    rerender({branchId:'other'});
    expect(result.current.kitchenSentItems).toEqual([]);expect(result.current.manualKitchenStations).toEqual([]);
  } finally {print.mockRestore();}
});
