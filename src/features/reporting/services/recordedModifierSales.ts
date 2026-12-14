import { supabase } from '@/api';
import { applySaleItemFilters, type EqBuilder, type ReportFilters } from '../reportFilters';
import { netSaleItemQuantity, netSaleItemRevenue, type SaleItemNumericLike } from '../numericIntegrity';

export interface ModifierSaleLine extends SaleItemNumericLike {
 id: string;
 product_id: string | null;
 unit_name: string | null;
 modifier_option_ids: unknown;
 modifiers_snapshot: unknown;
 product_name_snapshot: string | null;
 sale: { branch_id: string };
}

const MAX_LINES = 5000;
const PAGE_SIZE = 500;

export async function loadRecordedModifierSales(args: { branchIds: string[]; fromTs: string; toExclusiveTs: string; filters: ReportFilters }): Promise<ModifierSaleLine[]> {
 if (!args.branchIds.length) return [];
 const build = () => supabase.from('sale_items').select(
  `id,product_id,product_name_snapshot,unit_name,quantity,refunded_quantity,total,refunded_amount,modifier_option_ids,modifiers_snapshot,sale:sales!inner(branch_id,created_at,status,order_type,warehouse_id,cashier_id,customer_id,payment_method)`,
 ).in('sale.branch_id', args.branchIds).gte('sale.created_at', args.fromTs).lt('sale.created_at', args.toExclusiveTs)
  .in('sale.status', ['completed','returned','refunded']).order('id');

 const rows: ModifierSaleLine[] = [];
 let after: string | undefined;
 while (rows.length<=MAX_LINES) {
  const pageSize=Math.min(PAGE_SIZE,MAX_LINES-rows.length+1);
  // Rebuild the filtered builder instead of mutating past page cursors.
  const query=build();
  const filtered=applySaleItemFilters(query as unknown as EqBuilder,args.filters) as unknown as typeof query;
  const page=after ? filtered.gt('id',after) : filtered;
  const { data,error } = await page.limit(pageSize);
  if (error) throw error;
  const next=(data||[]) as unknown as ModifierSaleLine[];
  rows.push(...next);
  if (rows.length>MAX_LINES) throw new Error('RECORDED_MODIFIER_SALES_RANGE_TOO_LARGE');
  if (next.length<pageSize) break;
  const cursor=next[next.length-1]?.id;
  if (!cursor||cursor===after) throw new Error('RECORDED_MODIFIER_SALES_INVALID_PAGE');
  after=cursor;
 }
 return rows;
}

type SavedOption = { option_id: string; group_id: string; option_name: string; option_name_en?: string; price_delta: number|string };
function snapshot(line: ModifierSaleLine) {
 if (!Array.isArray(line.modifier_option_ids) || !Array.isArray(line.modifiers_snapshot)) return null;
 const ids=line.modifier_option_ids;
 const options=line.modifiers_snapshot as SavedOption[];
 if (new Set(ids).size !== ids.length || ids.length!==options.length) return null;
 if (!options.every(o=>o && typeof o.option_id==='string' && ids.includes(o.option_id) && typeof o.group_id==='string'
  && typeof o.option_name==='string' && (typeof o.price_delta==='number'||typeof o.price_delta==='string') && String(o.price_delta).trim()!=='' && Number.isFinite(Number(o.price_delta)))
  || new Set(options.map(o=>o.option_id)).size!==options.length) return null;
 return [...options].sort((a,b)=>a.option_id.localeCompare(b.option_id));
}

export function summarizeRecordedModifierSales(lines: ModifierSaleLine[], lang: 'ar'|'en') {
 const groups=new Map<string,{branchId:string;name:string;unit:string;options:string;quantity:number;total:number}>();
 for (const line of lines) {
  const options=snapshot(line);
  const key=JSON.stringify([line.sale.branch_id,line.product_id||line.id,line.unit_name,options?.map(o=>[o.group_id,o.option_id,Number(o.price_delta),o.option_name,o.option_name_en||''])??null]);
  const existing=groups.get(key)||{
   branchId:line.sale.branch_id,name:line.product_name_snapshot||(lang==='ar'?'اسم الصنف غير مسجل تاريخيًا':'Historical item name not recorded'),
   unit:line.unit_name||'',options:options===null?(lang==='ar'?'الإضافات غير مسجلة':'Modifier details not recorded')
    :options.length?options.map(o=>lang==='en'?o.option_name_en||o.option_name:o.option_name).join('، '):(lang==='ar'?'لا توجد إضافات مسجلة':'No modifiers recorded'),
   quantity:0,total:0,
  };
  existing.quantity+=netSaleItemQuantity(line);
  existing.total+=netSaleItemRevenue(line);
  groups.set(key,existing);
 }
 return [...groups.values()].sort((a,b)=>b.total-a.total);
}
