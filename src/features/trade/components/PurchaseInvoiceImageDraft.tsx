import {ImageReviewDialog} from '@/components/ocr/ImageReviewDialog';
import type {ImageCatalogItem,ImageCatalogCreateInput,ImageReviewRow} from '@/lib/ocr/imageReviewModel';

export type ScanCatalogItem=ImageCatalogItem;
export type ScannedPurchaseLine={line_type:'product'|'raw';product_id:string;raw_material_id:string;quantity:number;unit_cost:number;unit_name:string};
export function PurchaseInvoiceImageDraft({catalog,lang,onAppendMany,canCreateProduct=false,canCreateRaw=false,rawUnits=[],onCreate}:{
  catalog:readonly ScanCatalogItem[];lang:string;onAppendMany:(lines:ScannedPurchaseLine[])=>boolean;
  canCreateProduct?:boolean;canCreateRaw?:boolean;rawUnits?:readonly {id:string;name:string;symbol?:string|null}[];
  onCreate?:(input:ImageCatalogCreateInput)=>Promise<ScanCatalogItem|null>;
}){
  const ar=lang==='ar';
  function append(selected:ImageReviewRow[]){
    const batch:ScannedPurchaseLine[]=[];
    for(const row of selected){
      const match=catalog.find(item=>item.key===row.matchKey);
      if(!match)return false;
      batch.push({line_type:match.type,product_id:match.type==='product'?match.id:'',raw_material_id:match.type==='raw'?match.id:'',
        quantity:Number(row.quantity),unit_cost:Number(row.price),unit_name:row.unit.trim()});
    }
    return onAppendMany(batch);
  }
  return <ImageReviewDialog catalog={catalog} lang={lang} profile="purchase" onCommitRows={append}
    rootTestId="purchase-invoice-image-draft" popupTestId="purchase-invoice-ocr-popup"
    trigger={ar?'قراءة فاتورة من صورة':'Read invoice from image'} title={ar?'مراجعة بنود الصورة':'Review image rows'}
    canCreateProduct={canCreateProduct} canCreateRaw={canCreateRaw} rawUnits={rawUnits} onCreate={onCreate}/>;
}
