import { supabase } from '@/api';
import { fetchAllReportRows, type RangePageQuery } from '../fetchAllReportRows';
import { canonicalReportCurrency } from '../reportCurrency';

type Row = Record<string, unknown>;
export type InventoryLevel = {
  branchId: string; itemId: string; warehouseId: string; itemType: 'product' | 'raw' | 'manufactured'; name: string;
  code: string | null; unit: string | null; warehouse: string | null; quantity: number;
  costSource: string | null; currency: string | null; unitCost: number | null; stockValue: number | null;
};
type Scope = { branchIds: readonly string[]; warehouseId?: string; includeCost: boolean };

const read = (query: unknown) => fetchAllReportRows(query as RangePageQuery<Row>);
const label = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
const numeric = (value: unknown) => typeof value === 'number' || typeof value === 'string' && value.trim()
  ? (Number.isFinite(Number(value)) ? Number(value) : null) : null;
const knownCosts = new Set(['published_raw_price','product_catalog_cost','inventory_unit_catalog_cost']);
const failure = (branchId: string) => new Error(`FINANCIAL_REPORT_INCOMPLETE:inventory:${branchId}:INVALID_PAYLOAD`);
const within = (rows: Row[], branches: readonly string[]) => rows.filter(row => branches.includes(String(row.branch_id)));
const byBranchId = (rows: Row[]) => new Map(rows.map(row=>[`${row.branch_id}:${row.id}`,row]));
const optional = async (work: () => Promise<Row[]>): Promise<Row[]> => { try { return await work(); } catch { return []; } };

/** Current snapshot only. The invoker views enforce existing database RLS; no service role or historical reconstruction. */
export async function loadCurrentInventoryLevels(scope: Scope): Promise<InventoryLevel[]> {
  const branchIds = [...new Set(scope.branchIds)];
  if (!branchIds.length) return [];
  let query = supabase.from(scope.includeCost ? 'v_current_stock_position' : 'v_stock_balances_unified')
    .select(scope.includeCost
      ? 'item_type,item_id,item_name,branch_id,warehouse_id,quantity,unit_cost,current_stock_value,cost_source'
      : 'item_type,item_id,item_name,branch_id,warehouse_id,quantity')
    .in('branch_id', branchIds);
  if (scope.warehouseId) query = query.eq('warehouse_id', scope.warehouseId);
  const rows = await read(query.order('branch_id').order('item_type').order('item_id').order('warehouse_id'));
  const keys = new Set<string>();
  for (const row of rows) {
    const branchId = String(row.branch_id || '');
    const key = [branchId,row.item_type,row.item_id,row.warehouse_id].join(':');
    if (!branchIds.includes(branchId) || !['product','raw','manufactured'].includes(String(row.item_type))
      || !label(row.item_id) || !label(row.warehouse_id) || !label(row.item_name) || numeric(row.quantity) === null
      || scope.warehouseId && row.warehouse_id !== scope.warehouseId || keys.has(key)) throw failure(branchIds[0]);
    keys.add(key);
  }
  if (!rows.length) return [];
  // Minimal metadata from the same scoped catalog; omitted metadata is explicitly unknown.
  const readBranchMeta = async (table: string, columns: string, type?: string) => {
    const result: Row[] = [];
    for (const branchId of branchIds) {
      const ids = [...new Set(rows.filter(row => row.branch_id === branchId && (!type || row.item_type === type))
        .map(row => String(type ? row.item_id : row.warehouse_id)))];
      for (let offset = 0; offset < ids.length; offset += 100) {
        const chunk = ids.slice(offset,offset+100);
        const page = await optional(() => read(supabase.from(table).select(columns).eq('branch_id',branchId).in('id',chunk).order('id')));
        result.push(...page.filter(row => row.branch_id === branchId && chunk.includes(String(row.id))));
      }
    }
    return result;
  };
  const [warehouses,products,materials,units,branchSettings] = await Promise.all([
    readBranchMeta('warehouses','id,branch_id,name'),
    readBranchMeta('products','id,branch_id,sku,barcode','product'),
    readBranchMeta('raw_materials','id,branch_id,code,unit_id','raw'),
    readBranchMeta('inventory_units','id,branch_id,code,barcode,sku','manufactured'),
    scope.includeCost ? optional(() => read(supabase.from('branch_settings').select('branch_id,currency').in('branch_id',branchIds).order('branch_id'))) : Promise.resolve([]),
  ]);
  const measurementIds = [...new Set(materials.flatMap(row => label(row.unit_id) ? [String(row.unit_id)] : []))];
  const measurements: Row[] = [];
  for (let offset=0; offset<measurementIds.length; offset+=100) {
    const ids=measurementIds.slice(offset,offset+100);
    measurements.push(...(await optional(() => read(supabase.from('measurement_units').select('id,name,symbol').in('id',ids).order('id')))).filter(row=>ids.includes(String(row.id))));
  }
  const baseUnits: Row[] = [];
  for (const branchId of branchIds) {
    const ids=products.filter(row=>row.branch_id===branchId).map(row=>String(row.id));
    for (let offset=0; offset<ids.length; offset+=100) {
      const chunk=ids.slice(offset,offset+100);
      const candidates=await optional(() => read(supabase.from('product_units')
        .select('id,product_id,unit_name,is_base,conversion_factor,product:products!inner(branch_id)')
        .eq('product.branch_id',branchId).eq('is_base',true).in('product_id',chunk).order('id')));
      baseUnits.push(...candidates.filter(row=>chunk.includes(String(row.product_id)) && (row.product as Row | null)?.branch_id===branchId
        && row.is_base===true && numeric(row.conversion_factor)===1));
    }
  }
  const currencies = new Map(within(branchSettings,branchIds).flatMap(row=>{
    const value=canonicalReportCurrency(label(row.currency));
    return value ? [[String(row.branch_id),value] as const] : [];
  }));
  const materialById=byBranchId(materials),productById=byBranchId(products),unitById=byBranchId(units),warehouseById=byBranchId(warehouses);
  const measurementById=new Map(measurements.map(row=>[row.id,row]));
  const basesByProduct=new Map<string,Row[]>();
  for(const row of baseUnits){
    const key=`${(row.product as Row).branch_id}:${row.product_id}`;
    const entries=basesByProduct.get(key)??[];
    entries.push(row); basesByProduct.set(key,entries);
  }
  return rows.map(row=>{
    const branchId=String(row.branch_id),itemId=String(row.item_id),warehouseId=String(row.warehouse_id),itemType=row.item_type as InventoryLevel['itemType'];
    const identity=`${branchId}:${itemId}`;
    const item=(itemType==='raw'?materialById:itemType==='product'?productById:unitById).get(identity);
    const code=label(item?.sku)??label(item?.code)??label(item?.barcode);
    const rawUnit=measurementById.get(item?.unit_id);
    const bases=basesByProduct.get(identity)??[];
    const unit=itemType==='raw'?label(rawUnit?.symbol)??label(rawUnit?.name):itemType==='product'&&bases.length===1?label(bases[0].unit_name):null;
    const quantity=numeric(row.quantity)!;
    const costSource=scope.includeCost?label(row.cost_source):null,currency=scope.includeCost?currencies.get(branchId)??null:null;
    const cost=numeric(row.unit_cost),value=numeric(row.current_stock_value);
    // Missing price and missing currency are distinct from a recorded zero;
    // never substitute catalog defaults or another branch's currency.
    const trusted=scope.includeCost && currency && costSource && knownCosts.has(costSource)
      && cost!==null && cost>=0 && value!==null && Math.abs(value-quantity*cost)<=Math.max(0.000001,Math.abs(value)*1e-10);
    return {branchId,itemId,warehouseId,itemType,name:String(row.item_name),code,unit,warehouse:label(warehouseById.get(`${branchId}:${warehouseId}`)?.name),
      quantity,costSource,currency,unitCost:trusted?cost:null,stockValue:trusted?value:null};
  });
}
