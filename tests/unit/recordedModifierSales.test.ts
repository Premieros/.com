import { describe, expect, it, vi } from 'vitest';
const mock=vi.hoisted(()=>({from:vi.fn()}));
vi.mock('@/api',()=>({supabase:{from:mock.from}}));
import { loadRecordedModifierSales, summarizeRecordedModifierSales, type ModifierSaleLine } from '@/features/reporting/services/recordedModifierSales';
const base:ModifierSaleLine={id:'a',product_id:'p',unit_name:'piece',modifier_option_ids:[],modifiers_snapshot:[],product:{name:'Same'},sale:{branch_id:'one'},quantity:2,refunded_quantity:1,total:30,refunded_amount:10};
const option={group_id:'grp',option_id:'x',option_name:'إضافة',option_name_en:'Extra',price_delta:0};
describe('Premier recorded modifier combinations',()=>{
 it('preserves recorded net including zero and isolates unknown options, units, IDs and branches',()=>{
  const result=summarizeRecordedModifierSales([
   base,
   {...base,modifier_option_ids:['x'],modifiers_snapshot:[option]},
   {...base,modifier_option_ids:['x'],modifiers_snapshot:[]},
   {...base,product_id:'same-name-other-product',total:0,refunded_amount:0},
   {...base,unit_name:'box'},
   {...base,sale:{branch_id:'two'}},
  ],'en');
  expect(result).toHaveLength(6);
  expect(result.map(r=>r.options)).toContain('Modifier details not recorded');
  expect(result.map(r=>r.options)).toContain('Extra');
  expect(result.some(r=>r.total===0)).toBe(true);
  expect(result.reduce((n,r)=>n+r.total,0)).toBe(100);
 });
 it('queries only selected branches and date/status ranges and cannot fall back without a branch',async()=>{
  const builder={select:vi.fn(),in:vi.fn(),gte:vi.fn(),lt:vi.fn(),order:vi.fn(),eq:vi.fn(),limit:vi.fn().mockResolvedValue({data:[base],error:null})};
  for(const key of ['select','in','gte','lt','order','eq'] as const) builder[key].mockReturnValue(builder);
  mock.from.mockReturnValue(builder);
  const args={branchIds:['one'],fromTs:'2026-12-01',toExclusiveTs:'2026-12-02',filters:{product:'p'}};
  expect(await loadRecordedModifierSales({...args,branchIds:[]})).toEqual([]);
  expect(mock.from).not.toHaveBeenCalled();
  expect(await loadRecordedModifierSales(args)).toEqual([base]);
  expect(builder.select).toHaveBeenCalledWith(expect.stringContaining('sale:sales!inner'));
  expect(builder.in).toHaveBeenCalledWith('sale.branch_id',['one']);
  expect(builder.gte).toHaveBeenCalledWith('sale.created_at','2026-12-01');
  expect(builder.lt).toHaveBeenCalledWith('sale.created_at','2026-12-02');
  expect(builder.eq).toHaveBeenCalledWith('product_id','p');
 });
 it('reads via stable cursors and refuses to show a truncated 5,001-line result',async()=>{
  const builder={select:vi.fn(),in:vi.fn(),gte:vi.fn(),gt:vi.fn(),lt:vi.fn(),order:vi.fn(),limit:vi.fn()};
  for(const key of ['select','in','gte','gt','lt','order'] as const) builder[key].mockReturnValue(builder);
  let read=0;
  builder.limit.mockImplementation((limit:number)=>Promise.resolve({
   data:Array.from({length:limit},()=>({...base,id:String(++read).padStart(6,'0')})),error:null,
  }));
  mock.from.mockReturnValue(builder);
  await expect(loadRecordedModifierSales({branchIds:['one'],fromTs:'2026-12-01',toExclusiveTs:'2026-12-02',filters:{}})).rejects.toThrow('RECORDED_MODIFIER_SALES_RANGE_TOO_LARGE');
  expect(builder.gt).toHaveBeenLastCalledWith('id','005000');
  expect(builder.limit).toHaveBeenLastCalledWith(1);
  expect(builder.limit).toHaveBeenCalledTimes(11);
 });

});
