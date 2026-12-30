import { describe, expect, it } from 'vitest';
import { appendAllStockCountMaterials, resolveStockCountWarehouse, type StockCountWarehouse } from '@/features/inventory/utils/stockCountDraftScope';

const w=(id:string,branch_id:string,is_active:boolean,is_default=false)=>({id,branch_id,is_active,is_default,name:id,address:null,created_at:''}) as StockCountWarehouse;
describe('stock count real warehouse and all-material draft',()=>{
 it('uses current valid warehouse, real sole warehouse, unique default or explicit selection only',()=>{
  expect(resolveStockCountWarehouse([w('a','A',true),w('b','B',true),w('inactive','A',false,true)],'A')).toBe('a');
  expect(resolveStockCountWarehouse([w('a','A',true),w('a2','A',true,true)],'A')).toBe('a2');
  expect(resolveStockCountWarehouse([w('a','A',true),w('a2','A',true,true)],'A','a')).toBe('a');
  expect(resolveStockCountWarehouse([w('a','A',true),w('a2','A',true)],'A','foreign')).toBe('');
  expect(resolveStockCountWarehouse([w('a','A',false,true),w('b','B',true)],'A')).toBe('');
  expect(resolveStockCountWarehouse([w('a','A',true,true),w('a2','A',true,true)],'A')).toBe('');
 });
 it('lists every material once, preserves prior explicit quantity/reason, never guesses a count',()=>{
  const lines=appendAllStockCountMaterials([{item_id:'zero',counted_quantity:'0',reason:'checked'},{item_id:'',counted_quantity:'',reason:''}],['zero','new','legacy','new']);
  expect(lines).toEqual([{item_id:'zero',counted_quantity:'0',reason:'checked'},{item_id:'new',counted_quantity:'',reason:''},{item_id:'legacy',counted_quantity:'',reason:''}]);
  expect(appendAllStockCountMaterials(lines,['zero','new','legacy'])).toEqual(lines);
 });
});
