import type { RawMaterial } from '@/lib/types';
import type { ImageCatalogItem,ImageReviewRow } from '@/lib/ocr/imageReviewModel';
import { requireCountedQuantity } from '@/lib/operationalWriteGuards';
import type { StockCountExcelLine } from './stockCountExcel';

export function stockCountImageCatalog(materials:readonly RawMaterial[],branchId:string):ImageCatalogItem[]{
 return materials.filter(m=>m.is_active&&m.branch_id===branchId&&m.unit?.name).map(m=>({
  key:'raw:'+m.id,id:m.id,type:'raw',name:m.name,code:m.code,
  units:[...new Set([m.unit!.symbol,m.unit!.name].filter((u):u is string=>!!u))],
 }));
}

// The caller must also check the current authorized branch/warehouse and role.
// Preserve existing manually entered rows; full counts may fill prelisted blanks.
// Refuse duplicate materials and do
// not interpret a quantity in a different unit as a base-unit quantity.
export function buildStockCountImageDraft(
 rows:readonly ImageReviewRow[],catalog:readonly ImageCatalogItem[],
 current:readonly StockCountExcelLine[],fillPrelistedBlanks=false,
):StockCountExcelLine[]|null{
 if(!rows.length)return null;
 const byKey=new Map(catalog.map(item=>[item.key,item]));
 const existing=current.filter(line=>line.item_id||line.reason.trim()||line.counted_quantity.trim());
 const existingById=new Map(existing.filter(line=>line.item_id).map(line=>[line.item_id,line]));
 if(existingById.size!==existing.filter(line=>line.item_id).length)return null;
 const seen=new Set<string>();
 const filled=new Map<string,string>();
 const next:StockCountExcelLine[]=[];
 try{
  for(const row of rows){
   const material=byKey.get(row.matchKey);
   if(!row.included||row.kind==='summary'||!material||material.type!=='raw'||seen.has(material.id)||!material.units.includes(row.unit))return null;
   const prior=existingById.get(material.id);
   if(prior&&(!fillPrelistedBlanks||prior.counted_quantity.trim()!==''))return null;
   if(!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(row.quantity.trim()))return null;
   const quantity=requireCountedQuantity(row.quantity);
   if(!Number.isFinite(quantity))return null;
   seen.add(material.id);
   if(prior)filled.set(material.id,String(quantity));
   else next.push({item_id:material.id,counted_quantity:String(quantity),reason:''});
  }
 }catch{return null;}
 return [...existing.map(line=>filled.has(line.item_id)?{...line,counted_quantity:filled.get(line.item_id)!}:line),...next];
}
