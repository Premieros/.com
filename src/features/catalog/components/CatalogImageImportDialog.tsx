import {useRef,useState} from 'react';
import {Modal} from '@/components/Modal';
import {Button} from '@/components/Button';
import {Select} from '@/components/Input';
import {useLanguage} from '@/context/LanguageContext';
import {ImageReviewDialog} from '@/components/ocr/ImageReviewDialog';
import {catalog as api} from '@/api';
import {appendCatalogImageRows,type CatalogImageProduct} from '../catalogImageDraft';
import type {Category} from '@/lib/types';

type Props={branchId:string;branchName:string;categories:readonly Category[];isScopeAllowed:()=>boolean;onClose:()=>void;onSaved:()=>void};
type Result={code:string;status:'added'|'existing';product_id?:string};
export function CatalogImageImportDialog({branchId,branchName,categories,isScopeAllowed,onClose,onSaved}:Props){
 const {lang}=useLanguage(),ar=lang==='ar',tr=(a:string,e:string)=>ar?a:e;
 const [rows,setRows]=useState<CatalogImageProduct[]>([]),[category,setCategory]=useState('');
 const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[results,setResults]=useState<Result[]|null>(null),[notice,setNotice]=useState('');
 const lock=useRef(false);
 const canSave=rows.length>0&&!busy&&!unknown&&!results&&isScopeAllowed()&&(!category||categories.some(c=>c.id===category&&c.branch_id===branchId));
 async function save(){
  if(lock.current||!canSave||!isScopeAllowed())return;
  lock.current=true;setBusy(true);setNotice('');
  try{
   const response=await api.createCatalogImageProductBatch({p_branch_id:branchId,p_category_id:category||null,p_rows:rows});
   const data=response.data;
   if(response.error||!Array.isArray(data)||data.length!==rows.length||
      data.some((v,i)=>v.code!==rows[i].code||!['added','existing'].includes(v.status)||(v.status==='added'&&!v.product_id))){
    setUnknown(true);setNotice(tr('تعذر تأكيد النتيجة. راجع الكتالوج قبل أي محاولة أخرى.','Outcome unconfirmed. Review the catalogue before another attempt.'));return;
   }
   setResults(data);
   if(isScopeAllowed())onSaved();
  }catch{setUnknown(true);setNotice(tr('تعذر تأكيد النتيجة. راجع الكتالوج قبل أي محاولة أخرى.','Outcome unconfirmed. Review the catalogue before another attempt.'));}
  finally{lock.current=false;setBusy(false);}
 }
 return <Modal open onClose={()=>{if(!lock.current)onClose();}} closeDisabled={busy} title={tr('استيراد قائمة أصناف من صورة','Import a product list from an image')} size="lg" manageFocus>
  <div className="space-y-3" data-testid="catalog-image-import">
   <p className="text-sm font-medium">{tr('الفرع','Branch')}: {branchName}</p>
   <Select label={tr('القسم (اختياري)','Category (optional)')} value={category} disabled={busy||!!results||unknown} onChange={event=>setCategory(event.target.value)}>
    <option value="">{tr('بدون قسم','No category')}</option>
    {categories.filter(c=>c.branch_id===branchId).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
   </Select>
   {!busy&&!unknown&&!results&&isScopeAllowed()&&<ImageReviewDialog catalog={[]} lang={lang} profile="catalog"
    trigger={tr('قراءة قائمة من صورة','Read list from image')} title={tr('مراجعة قائمة الأصناف','Review product list')}
    rootTestId="catalog-image-read" popupTestId="catalog-image-review"
    onCommitRows={reviewed=>{
      if(lock.current||!isScopeAllowed())return false;
      const next=appendCatalogImageRows(rows,reviewed);
      if(!next){setNotice(tr('تحقق من الأكواد المكررة والوحدات والأسعار. لم تُضف أي صفوف.','Check duplicate codes, units and prices. No rows added.'));return false;}
      setRows(next);setNotice('');return true;
    }}/>}
   {rows.length>0&&<div className="space-y-1 max-h-64 overflow-y-auto" data-testid="catalog-image-draft">
    {rows.map((row,index)=><div key={row.code} className="rounded border border-ui-border p-2 flex gap-2 items-center text-xs">
     <div className="flex-1 min-w-0"><p className="font-medium break-words">{row.name}</p><p className="text-ui-muted"><bdi>{row.code}</bdi> · {row.unit} · <bdi>{row.price}</bdi></p>{results?.[index]&&<p>{results[index].status==='added'?tr('أضيف','Added'):tr('الموجود لم يتغير','Existing item unchanged')}</p>}</div>
     {!busy&&!results&&!unknown&&<Button type="button" variant="outline" size="sm" onClick={()=>setRows(old=>old.filter(r=>r.code!==row.code))}>{tr('إزالة','Remove')}</Button>}
    </div>)}
   </div>}
   <p className="text-xs text-ui-muted">{tr('الكود يحفظ كـ SKU. السعر هو سعر البيع، التكلفة 0 حتى مراجعتها، ولا يتغير رصيد المخزون. الأصناف الموجودة لا تعدّل.','Code is saved as SKU. Price is the selling price, cost starts at 0 until reviewed, and stock is not changed. Existing products are not edited.')}</p>
   {notice&&<p role="alert" className="text-sm text-ui-danger">{notice}</p>}
   {results&&<p role="status">{tr('تمت الإضافة','Added')}: {results.filter(r=>r.status==='added').length} · {tr('موجودة مسبقاً','Already exist')}: {results.filter(r=>r.status==='existing').length}</p>}
   <div className="flex gap-2 justify-end"><Button variant="secondary" disabled={busy} onClick={()=>{if(!lock.current)onClose();}}>{tr('إغلاق','Close')}</Button>
    <Button disabled={!canSave} onClick={()=>void save()}>{busy?tr('جارٍ الحفظ…','Saving…'):tr('تأكيد إضافة الأصناف','Confirm creating products')}</Button>
   </div>
  </div>
 </Modal>;
}
