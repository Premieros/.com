import {normalizeInvoiceText} from './imageReviewRows';
export const CATALOG_IMAGE_UNITS = ['piece','carton','box','pack','kg','liter','meter','gram'] as const;
export type CatalogImageUnit=typeof CATALOG_IMAGE_UNITS[number];
const synonyms:Readonly<Record<CatalogImageUnit,readonly string[]>>={
 piece:['piece','pieces','pc','pcs','قطعة','قطعه'],
 carton:['carton','كرتونة','كرتونه','كرتون'],
 box:['box','علبة','علبه'],
 pack:['pack','عبوة','عبوه'],
 kg:['kg','كجم','كيلو','كيلوجرام'],
 liter:['liter','l','لتر'],
 meter:['meter','m','متر'],
 gram:['gram','g','جم','جرام'],
};
export function catalogImageUnit(value:string):CatalogImageUnit|'' {
 const normalized=normalizeInvoiceText(value);
 return CATALOG_IMAGE_UNITS.find(unit=>synonyms[unit].some(alias=>normalizeInvoiceText(alias)===normalized))??'';
}
