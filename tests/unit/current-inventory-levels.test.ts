import { beforeEach, describe, expect, it, vi } from 'vitest';
const {from}=vi.hoisted(()=>({from:vi.fn()}));
vi.mock('@/api',()=>({supabase:{from}}));
import { loadCurrentInventoryLevels } from '../../src/features/reporting/services/currentInventoryLevels';
import { loadInventoryBatchRows } from '../../src/features/reporting/services/reportInventoryLoaders';

type Row=Record<string,unknown>;
const positions:Row[]=[
  {branch_id:'A',warehouse_id:'WA',item_type:'product',item_id:'P1',item_name:'Product 1',quantity:-2,unit_cost:12,current_stock_value:-24,cost_source:'product_catalog_cost'},
  {branch_id:'A',warehouse_id:'WA',item_type:'raw',item_id:'R1',item_name:'Raw 1',quantity:3.5,unit_cost:0,current_stock_value:0,cost_source:'published_raw_price'},
  {branch_id:'B',warehouse_id:'WB',item_type:'raw',item_id:'R2',item_name:'Raw 2',quantity:7,unit_cost:0,current_stock_value:0,cost_source:'no_published_price_zero'},
  {branch_id:'B',warehouse_id:'WB',item_type:'manufactured',item_id:'M1',item_name:'Unit 1',quantity:5,unit_cost:4,current_stock_value:20,cost_source:'inventory_unit_catalog_cost'},
  {branch_id:'C',warehouse_id:'WC',item_type:'product',item_id:'P9',item_name:'Forbidden',quantity:99,unit_cost:100,current_stock_value:9900,cost_source:'product_catalog_cost'},
];
const tables:Record<string,Row[]>={
  v_current_stock_position:positions,v_stock_balances_unified:positions,
  warehouses:[{id:'WA',branch_id:'A',name:'Warehouse A'},{id:'WB',branch_id:'B',name:'Warehouse B'}],
  products:[{id:'P1',branch_id:'A',sku:'SKU-P1'}],
  raw_materials:[{id:'R1',branch_id:'A',code:'R1',unit_id:'KG'},{id:'R2',branch_id:'B',code:'R2',unit_id:'L'}],
  inventory_units:[{id:'M1',branch_id:'B',code:'M1'}],
  measurement_units:[{id:'KG',name:'Kilogram',symbol:'kg'},{id:'L',name:'Litre',symbol:'L'}],
  product_units:[{id:'U1',product_id:'P1',product:{branch_id:'A'},unit_name:'box',is_base:true,conversion_factor:1}],
  branch_settings:[{branch_id:'A',currency:'EGP'},{branch_id:'B',currency:'USD'}],
};
const requests:Array<{table:string;select:string;filters:Record<string,unknown>}>=[];
function builder(table:string,forceForeign=false){
  let values=tables[table]??[],select='';
  const filters:Record<string,unknown>={};
  const get=(row:Row,key:string)=>key.split('.').reduce<unknown>((value,part)=>value && typeof value==='object'?(value as Row)[part]:undefined,row);
  const q={
    select:(columns:string)=>{select=columns;return q;},
    in:(key:string,ids:unknown[])=>{filters[key]=ids;values=values.filter(row=>ids.includes(get(row,key)));return q;},
    eq:(key:string,value:unknown)=>{filters[key]=value;values=values.filter(row=>get(row,key)===value);return q;},
    order:()=>q,
    range:async(start:number,end:number)=>{
      requests.push({table,select,filters});
      return {data:(forceForeign&&table==='v_current_stock_position'?positions:values).slice(start,end+1),error:null};
    },
  };
  return q;
}
beforeEach(()=>{requests.length=0;from.mockReset();from.mockImplementation((table:string)=>builder(table));});
describe('current inventory levels source',()=>{
  it('reads signed quantities, scoped units and known current cost without blending currencies',async()=>{
    const rows=await loadCurrentInventoryLevels({branchIds:['A','B'],includeCost:true});
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({itemId:'P1',unit:'box',quantity:-2,unitCost:12,stockValue:-24,currency:'EGP',code:'SKU-P1'}),
      expect.objectContaining({itemId:'R1',unit:'kg',quantity:3.5,unitCost:0,stockValue:0,costSource:'published_raw_price'}),
      expect.objectContaining({itemId:'R2',unit:'L',quantity:7,unitCost:null,stockValue:null,costSource:'no_published_price_zero'}),
      expect.objectContaining({itemId:'M1',unit:null,quantity:5,unitCost:4,stockValue:20,currency:'USD'}),
    ]));
    expect(requests[0]).toMatchObject({table:'v_current_stock_position',filters:{branch_id:['A','B']}});
    expect(rows.some(row=>row.branchId==='C')).toBe(false);
  });
  it('retains warehouse scope and does not query or expose cost when not requested',async()=>{
    const rows=await loadCurrentInventoryLevels({branchIds:['A','B'],warehouseId:'WA',includeCost:false});
    expect(rows.map(row=>row.itemId)).toEqual(['P1','R1']);
    expect(rows.every(row=>row.unitCost===null&&row.stockValue===null&&row.currency===null)).toBe(true);
    expect(requests[0]).toMatchObject({table:'v_stock_balances_unified',filters:{branch_id:['A','B'],warehouse_id:'WA'}});
    expect(requests[0].select).not.toContain('unit_cost');
    expect(requests.some(row=>row.table==='branch_settings')).toBe(false);
  });
  it('rejects foreign rows and never performs an unscoped current or legacy read',async()=>{
    expect(await loadCurrentInventoryLevels({branchIds:[],includeCost:true})).toEqual([]);
    expect(await loadInventoryBatchRows({branchId:null,branchIds:[]})).toEqual({rawRows:[],unitRows:[]});
    expect(from).not.toHaveBeenCalled();
    from.mockImplementation((table:string)=>builder(table,true));
    await expect(loadCurrentInventoryLevels({branchIds:['A','B'],includeCost:true})).rejects.toThrow('FINANCIAL_REPORT_INCOMPLETE:inventory');
  });
});
