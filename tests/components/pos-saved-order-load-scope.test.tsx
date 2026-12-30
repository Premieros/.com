import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order, OrderItem, Product } from '@/lib/types';
const m=vi.hoisted(()=>({load:vi.fn(),show:vi.fn(),tableWrite:vi.fn(),actor:'operator-a',lang:'en'}));
vi.mock('@/api',()=>({supabase:{from:()=>{const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:null})};return q;}},floorPlan:{setTableStatus:m.tableWrite}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.actor,is_active:true},session:{user:{id:m.actor}}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:m.lang,t:(key:string)=>key})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/features/pos/services/posOrders',()=>({fetchOrderForWorkspace:m.load}));
import { usePosOrder } from '@/features/pos/hooks/usePosOrderBase';
const product=(branch_id:string)=>({id:'item-product',name:'Synthetic item',branch_id,sale_price:5} as Product);
const response=(branch:string,qty:number)=>({
 order:{id:'saved-order',order_number:'SYNTHETIC',branch_id:branch,order_type:'takeaway',status:'open',table_id:null,discount_amount:0,customer_id:null,notes:'',guest_count:null} as unknown as Order,
 items:[{id:'line',order_id:'saved-order',product_id:'item-product',quantity:qty,unit_price:5,discount_amount:0,bonus_quantity:0,modifier_option_ids:[]} as unknown as OrderItem],
 products:[product(branch)],table:null,
});
function defer(){let resolve!:(v:ReturnType<typeof response>)=>void;const promise=new Promise<ReturnType<typeof response>>(r=>{resolve=r;});return {promise,resolve};}
const useWorkspace=(branch:string)=>usePosOrder({branchId:branch,branchName:branch,orderId:'saved-order',customers:[],effSettings:null,activeShift:null,products:[product(branch)],stockMap:{'item-product':100}});
describe('saved workspace scope and unsent local cart',()=>{
 beforeEach(()=>{m.load.mockReset();m.show.mockReset();m.tableWrite.mockReset();m.actor='operator-a';m.lang='en';});
 it.each(['branch','actor'] as const)('rejects delayed obsolete %s source despite same route id',async(change)=>{
   const previous=defer(), next=defer();m.load.mockReturnValueOnce(previous.promise).mockReturnValueOnce(next.promise);
   const {result,rerender}=renderHook(({branch})=>useWorkspace(branch),{initialProps:{branch:'branch-a'}});
   await waitFor(()=>expect(m.load).toHaveBeenCalledExactlyOnceWith('saved-order','branch-a'));
   expect(result.current.orderLoading).toBe(true);expect(result.current.cart).toEqual([]);
   if(change==='actor')m.actor='operator-b';
   const branch=change==='branch'?'branch-b':'branch-a';rerender({branch});
   await waitFor(()=>expect(m.load).toHaveBeenCalledTimes(2));
   expect(m.load).toHaveBeenLastCalledWith('saved-order',branch);
   await act(async()=>next.resolve(response(branch,2)));
   await waitFor(()=>expect(result.current.orderLoading).toBe(false));
   expect(result.current.cart[0]?.quantity).toBe(2);
   await act(async()=>previous.resolve(response('branch-a',9)));
   expect(result.current.cart[0]?.quantity).toBe(2);
   expect(result.current.cart[0]?.product.branch_id).toBe(branch);
   expect(result.current.activeOrderId).toBe('saved-order');
   expect(m.tableWrite).not.toHaveBeenCalled();
 });
 it('retains unsent manual changes on same-scope locale/render changes without rereading',async()=>{
   m.load.mockResolvedValueOnce(response('branch-a',1));
   const {result,rerender}=renderHook(()=>useWorkspace('branch-a'));
   await waitFor(()=>expect(result.current.orderLoading).toBe(false));
   act(()=>result.current.addToCart(product('branch-a')));
   expect(result.current.cart[0]?.quantity).toBe(2);
   m.lang='ar';rerender();await act(async()=>{});
   expect(m.load).toHaveBeenCalledTimes(1);
   expect(result.current.cart[0]?.quantity).toBe(2);
   expect(m.tableWrite).not.toHaveBeenCalled();
 });
});
