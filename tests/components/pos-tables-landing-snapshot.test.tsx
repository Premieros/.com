import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PosTablesSidebar } from '@/features/pos/components/tables/PosTablesSidebar';
import { useActiveOrders } from '@/features/pos/hooks/useActiveOrders';
import type { PosRealtimeData } from '@/features/pos/types';
const mock = vi.hoisted(() => ({ fetch: vi.fn(), lang:'en', select:vi.fn(), quick:vi.fn(), retry:vi.fn() }));
const empty:PosRealtimeData = { orders:[], tables:[], orderItems:[], kitchenSends:[], watchedOrderIds:[] };
const table = { id:'table-a', branch_id:'a', name:'Table 1', status:'vacant', capacity:4 } as PosRealtimeData['tables'][number];
const occupied:PosRealtimeData = {...empty,tables:[table],orders:[{id:'order-a',branch_id:'a',table_id:'table-a',order_number:'123',status:'open',order_type:'dine_in',total:20} as PosRealtimeData['orders'][number]],orderItems:[{id:'item-a',order_id:'order-a',quantity:1} as PosRealtimeData['orderItems'][number]],watchedOrderIds:['order-a']};
vi.mock('@/features/pos/services/posOrders',()=>({fetchActiveOrders:mock.fetch,EMPTY_POS_REALTIME:{orders:[],tables:[],orderItems:[],kitchenSends:[],watchedOrderIds:[]}}));
vi.mock('@/features/pos/services/posRealtime',()=>({posRealtimeEventMatchesWatchedOrders:()=>true,subscribePosRealtime:()=>()=>{}}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:mock.lang,t:(key:string)=>key})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:vi.fn()})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>()=>false}));
vi.mock('@/features/pos/hooks/usePosPermissions',()=>({usePosPermissions:()=>({canTransferOrder:false})}));
vi.mock('@/api',()=>({supabase:{}}));
function Landing(){
  const live=useActiveOrders('a');
  return <PosTablesSidebar branchId="a" snapshotLoading={live.loading} snapshotError={live.error} onRetrySnapshot={()=>void live.refresh()}
    tables={live.tables} areas={[]} ordersByTable={live.ordersByTable} itemsByOrder={live.itemsByOrder} kitchenSendsByOrder={live.kitchenSendsByOrder}
    currency="EGP" orderCounts={{dine_in:live.counts.dineIn,takeaway:live.counts.takeaway,delivery:live.counts.delivery,drive_thru:live.counts.driveThru}}
    onStartQuick={mock.quick} onSelectTable={mock.select} />;
}
beforeEach(()=>{mock.fetch.mockReset();mock.select.mockReset();mock.quick.mockReset();mock.lang='en';Object.defineProperty(document,'hidden',{configurable:true,value:false});});
afterEach(()=>{cleanup();delete (document as unknown as {hidden?:boolean}).hidden;});
it('never shows selectable vacant tables from a pending partial table snapshot; opens the actual table only after confirmed orders',async()=>{
  let finish!:(v:PosRealtimeData)=>void;
  mock.fetch.mockImplementationOnce((_branch,onTables)=>{onTables([table]);return new Promise<PosRealtimeData>(resolve=>{finish=resolve;});});
  render(<Landing/>);
  expect(screen.getByRole('status')).toHaveTextContent('Loading table and order status');
  expect(screen.queryByTestId('pos-table-grid')).not.toBeInTheDocument();
  expect(screen.queryByText('No matching tables')).not.toBeInTheDocument();
  expect(screen.getByTestId('pos-browse-dine_in')).toBeDisabled();
  fireEvent.click(screen.getByTestId('pos-start-quick-order'));
  expect(mock.quick).toHaveBeenCalledTimes(1);
  expect(mock.select).not.toHaveBeenCalled();
  await act(async()=>finish(occupied));
  expect(screen.getByTestId('pos-table-grid')).toBeVisible();
  fireEvent.click(screen.getByTestId('pos-dining-map-toggle'));
  const realTable=screen.getByRole('button',{name:/Table 1.*Occupied.*#123/});
  fireEvent.click(realTable);
  expect(mock.select).toHaveBeenCalledWith(table);
});
it('shows explicit retry in Arabic on a failed snapshot and only shows true empty after verified success',async()=>{
  mock.lang='ar';
  mock.fetch.mockRejectedValueOnce(new Error('snapshot failed')).mockResolvedValueOnce(empty);
  render(<Landing/>);
  await act(async()=>{});
  expect(screen.getByRole('alert')).toHaveTextContent('تعذر تحميل حالة الطاولات والطلبات');
  expect(screen.queryByText('لا توجد طاولات مطابقة')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'إعادة المحاولة'}));
  await act(async()=>{});
  expect(screen.getByText('لا توجد طاولات مطابقة')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(mock.fetch).toHaveBeenCalledTimes(2);
});
