import {catalogImageUnit} from './catalogImageUnits';
import {normalizeInvoiceText,type ImageReviewLine,type ImageReviewProfile} from './imageReviewRows';
export type ImageCatalogItem={key:string;id:string;type:'product'|'raw';name:string;units:readonly string[];code?:string|null;barcode?:string|null};
export type ImageReviewRow=ImageReviewLine&{id:string;included:boolean;matchKey:string;query:string};
export type ImageCatalogCreateInput={type:'product'|'raw';name:string;code:string;unit:string;unitId:string;salePrice:string};
export function makeImageReviewRows(lines:readonly ImageReviewLine[],catalog:readonly ImageCatalogItem[]):ImageReviewRow[]{
  const byCode=new Map<string,ImageCatalogItem[]>(),byName=new Map<string,ImageCatalogItem[]>();
  const add=(map:Map<string,ImageCatalogItem[]>,value:string,item:ImageCatalogItem)=>{
    const key=normalizeInvoiceText(value);if(!key)return;
    const bucket=map.get(key)??[];if(!bucket.some(existing=>existing.key===item.key))bucket.push(item);map.set(key,bucket);
  };
  catalog.forEach(item=>{add(byName,item.name,item);if(item.code)add(byCode,item.code,item);if(item.barcode)add(byCode,item.barcode,item);});
  return lines.map((line,index)=>{
    const code=normalizeInvoiceText(line.code),name=normalizeInvoiceText(line.name);
    const candidates=(code?byCode.get(code):byName.get(name))??[];
    // A unique exact match is a visible suggestion, not an approved item.
    const match=line.kind!=='summary'&&candidates.length===1?candidates[0]:null;
    const unit=match?.type==='raw'&&line.unit
      ?match.units.find(value=>normalizeInvoiceText(value)===normalizeInvoiceText(line.unit))??''
      :line.unit;
    return {...line,unit,id:String(index),included:line.kind!=='summary',matchKey:match?.key??'',query:line.name||line.code};
  });
}
const validNumber=(value:string,positive=false)=>/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())&&Number.isFinite(Number(value))&&(positive?Number(value)>0:Number(value)>=0);
export function isReviewRowValid(row:ImageReviewRow,catalog:readonly ImageCatalogItem[],profile:ImageReviewProfile){
  if(!row.included||row.kind==='summary')return false;
  if(profile==='catalog')return !!row.name.trim()&&row.name.trim().length<=200&&/^[\p{L}\p{N}._/-]{1,64}$/u.test(row.code.trim())&&validNumber(row.price)&&Number(row.price)<=999999999999&&!!catalogImageUnit(row.unit);
  const match=catalog.find(item=>item.key===row.matchKey);
  if(!match||!validNumber(row.quantity,profile!=='stock_count')||!row.unit.trim()||row.unit.length>50)return false;
  if(match.type==='raw'&&!match.units.includes(row.unit))return false;
  if(profile==='purchase'&&(!validNumber(row.price)||!Number.isFinite(Number(row.quantity)*Number(row.price))))return false;
  return true;
}
