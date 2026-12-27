import type { ImageReviewRow } from '@/lib/ocr/imageReviewModel';
import { catalogImageUnit,type CatalogImageUnit } from '@/lib/ocr/catalogImageUnits';

export type CatalogImageProduct={name:string;code:string;unit:CatalogImageUnit;price:number};
export function appendCatalogImageRows(previous:readonly CatalogImageProduct[],rows:readonly ImageReviewRow[]):CatalogImageProduct[]|null{
 const seen=new Set(previous.map(row=>row.code.toLocaleLowerCase()));
 const additions:CatalogImageProduct[]=[];
 if(!rows.length||previous.length+rows.length>200)return null;
 for(const row of rows){
  const name=row.name.trim(),code=row.code.trim(),unit=catalogImageUnit(row.unit);
  if(!row.included||row.kind==='summary'||!name||name.length>200||!/^([\p{L}\p{N}._/-]){1,64}$/u.test(code)||seen.has(code.toLocaleLowerCase())||!unit||
    !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(row.price.trim())||!Number.isFinite(Number(row.price))||Number(row.price)<0||Number(row.price)>999999999999)return null;
  seen.add(code.toLocaleLowerCase());additions.push({name,code,unit,price:Number(row.price)});
 }
 return [...previous,...additions];
}
