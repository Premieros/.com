export type ManualProductRow = { name: string; price: string; categoryId: string; barcode: string };
export type ManualProductInput = { name: string; price: number; category_id: string; barcode: string | null };
export type ManualProductResult = { product_id: string; barcode: string };
export type ManualBatchReply = { success: true; request_id: string; rows: ManualProductResult[] } | { success: false; error: string; row?: number };
export const MAX_MANUAL_ROWS = 100;
export const emptyManualProduct = (): ManualProductRow => ({ name: '', price: '', categoryId: '', barcode: '' });
const digits = (v: string) => v.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16));
export function validateManualRows(rows: readonly ManualProductRow[], allowedCategories: ReadonlySet<string>): { rows: ManualProductInput[]; errors: Record<number, string> } {
  const errors: Record<number, string> = {}, output: ManualProductInput[] = [], seen = new Set<string>();
  rows.forEach((row,index) => {
    const name=row.name.trim(), priceText=digits(row.price.trim()).replace('٫','.'), barcode=digits(row.barcode.trim());
    const price=Number(priceText);
    const error=!name||name.length>200?'INVALID_NAME':!row.categoryId?'CATEGORY_REQUIRED':!allowedCategories.has(row.categoryId)?'INVALID_CATEGORY':
      !/^\d+(?:\.\d{1,2})?$/.test(priceText)||!Number.isFinite(price)||price>9999999999.99?'INVALID_PRICE':
      barcode&&!/^\d{1,40}$/.test(barcode)?'INVALID_BARCODE':barcode&&seen.has(barcode)?'DUPLICATE_BARCODE':null;
    if(error) errors[index]=error;
    if(barcode)seen.add(barcode);
    output.push({name,price,category_id:row.categoryId,barcode:barcode||null});
  });
  return {rows:output,errors};
}
export type PendingManualBatch = { requestId: string; rows: ManualProductRow[] };
const pendingKey=(user:string,branch:string)=>`premier:manual-product-batch:${user}:${branch}`;
export function readPendingManualBatch(user:string,branch:string): PendingManualBatch|null {
  try {
    const value=sessionStorage.getItem(pendingKey(user,branch)); if(!value)return null;
    const p=JSON.parse(value) as PendingManualBatch;
    if(typeof p.requestId!=='string'||!Array.isArray(p.rows)||p.rows.length<1||p.rows.length>MAX_MANUAL_ROWS||p.rows.some(r=>!r||['name','price','categoryId','barcode'].some(k=>typeof r[k as keyof ManualProductRow]!=='string')))return null;
    return p;
  } catch{return null;}
}
export function persistPendingManualBatch(user:string,branch:string,p:PendingManualBatch): boolean {
  try{sessionStorage.setItem(pendingKey(user,branch),JSON.stringify(p));return true;}catch{return false;}
}
export function clearPendingManualBatch(user:string,branch:string,requestId:string) {
  try{if(readPendingManualBatch(user,branch)?.requestId===requestId)sessionStorage.removeItem(pendingKey(user,branch));}catch{/* retain exact retry receipt */}
}
