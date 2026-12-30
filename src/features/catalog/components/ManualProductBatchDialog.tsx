import {useMemo,useRef,useState} from 'react';
import {Plus,Trash2} from 'lucide-react';
import {Modal} from '@/components/Modal';
import {Button} from '@/components/Button';
import {Input,Select} from '@/components/Input';
import {useLanguage} from '@/context/LanguageContext';
import {useAuth} from '@/context/AuthContext';
import {catalog} from '@/api';
import type {Category} from '@/lib/types';
import {MAX_MANUAL_ROWS,emptyManualProduct,validateManualRows,readPendingManualBatch,persistPendingManualBatch,clearPendingManualBatch,type ManualProductRow,type ManualProductResult} from '../manualProductBatch';

type Props={branchId:string;branchName:string;categories:readonly Category[];isScopeAllowed:()=>boolean;onClose:()=>void;onSaved:()=>void};
const errorText:Record<string,[string,string]>={
 INVALID_NAME:['اسم الصنف مطلوب (حتى 200 حرف)','Product name is required (up to 200 characters)'],
 CATEGORY_REQUIRED:['اختر التصنيف','Choose a category'],INVALID_CATEGORY:['التصنيف غير متاح في هذا الفرع','Category is unavailable in this branch'],
 INVALID_PRICE:['أدخل سعر بيع صالح حتى منزلتين عشريتين','Enter a valid sale price with up to two decimals'],
 INVALID_BARCODE:['الباركود يجب أن يكون أرقامًا فقط (حتى 40 رقمًا)','Barcode must be digits only (up to 40 digits)'],
 DUPLICATE_BARCODE:['الباركود مكرر أو مستخدم في الفرع','Barcode is duplicated or already used in the branch'],
 BARCODE_ALLOCATION_FAILED:['تعذر تخصيص باركود. لم يتم الحفظ','Barcode allocation failed. Nothing saved'],
 CREATE_FAILED:['تعذر حفظ الصنف. لم يتم حفظ الدفعة','Product creation failed. The batch was not saved'],
 REQUEST_CHANGED:['الطلب تغير؛ راجع الكتالوج قبل أي إعادة','Request changed; review the catalogue before retrying'],
 INVALID_ROWS:['عدد الصفوف غير صالح','Invalid row count'],INVALID_ROW:['راجع بيانات الصنف','Check product fields'],
};
export function ManualProductBatchDialog({branchId,branchName,categories,isScopeAllowed,onClose,onSaved}:Props){
 const {lang}=useLanguage(),ar=lang==='ar',tr=(a:string,e:string)=>ar?a:e;
 const {user}=useAuth(),uid=user?.id||'';
 const [initial]=useState(()=>uid?readPendingManualBatch(uid,branchId):null);
 const [rows,setRows]=useState<ManualProductRow[]>(initial?.rows??[emptyManualProduct(),emptyManualProduct(),emptyManualProduct()]);
 const [pending,setPending]=useState<string|null>(initial?.requestId??null),[busy,setBusy]=useState(false),[result,setResult]=useState<ManualProductResult[]|null>(null);
 const [notice,setNotice]=useState(''),[serverRow,setServerRow]=useState<{row:number;error:string}|null>(null);
 const lock=useRef(false);
 const branchCategories=useMemo(()=>categories.filter(c=>c.branch_id===branchId),[categories,branchId]);
 const allowed=useMemo(()=>new Set(branchCategories.map(c=>c.id)),[branchCategories]);
 const validated=validateManualRows(rows,allowed);
 const scope=!!uid&&isScopeAllowed();
 const enabled=!busy&&!result&&scope&&rows.length>0&&(!!pending||Object.keys(validated.errors).length===0);
 const editable=!busy&&!pending&&!result&&scope;
 const update=(i:number,part:Partial<ManualProductRow>)=>{if(!editable)return;setRows(old=>old.map((r,n)=>n===i?{...r,...part}:r));setServerRow(null);setNotice('');};
 const message=(code:string)=>errorText[code]?.[ar?0:1]||tr('راجع بيانات الأصناف وحاول مرة أخرى','Check product data and try again');
 async function save(){
  if(lock.current||!enabled||!isScopeAllowed())return;
  const id=pending||crypto.randomUUID();
  if(!persistPendingManualBatch(uid,branchId,{requestId:id,rows})){setNotice(tr('تعذر حفظ معرف المحاولة على هذا الجهاز. لم يتم الإرسال.','Could not preserve the request ID. Nothing sent.'));return;}
  lock.current=true;setBusy(true);setPending(id);setNotice('');setServerRow(null);
  try{
   const response=await catalog.createManualProductBatch({p_branch_id:branchId,p_request_id:id,p_rows:validated.rows});
   const data=response.data;
   if(!response.error&&data?.success===false&&typeof data.error==='string'&&data.error!=='REQUEST_CHANGED'){
    clearPendingManualBatch(uid,branchId,id);setPending(null);setNotice(tr('لم يتم حفظ أي صنف. راجع الصف المحدد.','No products were saved. Check the highlighted row.'));
    if(data.row&&data.row>=1&&data.row<=rows.length)setServerRow({row:data.row-1,error:data.error});else setNotice(message(data.error));return;
   }
   if(response.error||!data?.success||data.request_id!==id||!Array.isArray(data.rows)||data.rows.length!==rows.length||new Set(data.rows.map(r=>r.product_id)).size!==rows.length||new Set(data.rows.map(r=>r.barcode)).size!==rows.length||data.rows.some((r,i)=>!r.product_id||!/^\d{1,40}$/.test(r.barcode)||(validated.rows[i].barcode!==null?r.barcode!==validated.rows[i].barcode:!/^\d{13}$/.test(r.barcode)))){
    setNotice(tr('النتيجة غير مؤكدة. تحقق بنفس معرّف المحاولة، ولا تنشئ دفعة جديدة.','Outcome unconfirmed. Check again using the same request, not a new batch.'));return;
   }
   setResult(data.rows);clearPendingManualBatch(uid,branchId,id);setPending(null);
   if(isScopeAllowed())onSaved();
  }catch{setNotice(tr('النتيجة غير مؤكدة. تحقق بنفس معرّف المحاولة، ولا تنشئ دفعة جديدة.','Outcome unconfirmed. Check again using the same request, not a new batch.'));}
  finally{lock.current=false;setBusy(false);}
 }
 return <Modal open onClose={()=>{if(!lock.current)onClose();}} closeDisabled={busy} closeLabel={tr('إغلاق','Close')} title={tr('إضافة عدة أصناف','Add multiple products')} size="2xl" manageFocus scrollBody={false}>
  <div data-testid="manual-product-batch" className="flex min-h-0 flex-1 flex-col overflow-hidden">
   <div className="shrink-0 space-y-1 border-b border-ui-border px-3 py-2 sm:px-6 sm:py-3">
    <p className="text-sm font-medium">{tr('الفرع','Branch')}: {branchName} · <bdi>{rows.length}</bdi> {tr('صنف','products')}</p>
    <p className="text-xs text-ui-muted">{tr('التصنيف والسعر مطلوبان لكل صنف. اترك الباركود فارغًا للتوليد التلقائي. التكلفة المبدئية 0 ووحدة البيع قطعة وسعر الجملة يساوي البيع حتى تعديله؛ المخزون لا يتغير.','Category and price are required. Leave barcode blank for auto-assignment. Initial cost is 0, sale unit is piece and wholesale defaults to sale price until edited; stock is unchanged.')}</p>
    {!branchCategories.length&&<p role="alert" className="text-sm text-ui-danger">{tr('أضف تصنيفات لهذا الفرع أولًا.','Create categories for this branch first.')}</p>}
    {!scope&&<p role="alert" className="text-sm text-ui-danger">{tr('الفرع أو الصلاحيات تغيرت. لا يمكن الحفظ.','Branch or permissions changed. Saving is unavailable.')}</p>}
   </div>
   <div data-testid="manual-product-rows" className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-y-contain touch-manipulation px-3 py-2 sm:px-6 sm:py-3">
    {rows.map((row,i)=>{const error=serverRow?.row===i?serverRow.error:validated.errors[i];return <div key={i} data-testid={`manual-product-row-${i}`} className="grid grid-cols-2 gap-2 rounded-xl border border-ui-border bg-ui-surface p-2 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,.8fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end sm:p-3">
     <div className="col-span-2 sm:col-span-1"><Input label={tr('اسم الصنف','Product name')} required disabled={!editable} maxLength={200} value={row.name} onChange={e=>update(i,{name:e.target.value})}/></div>
     <Input label={tr('سعر البيع','Sale price')} required disabled={!editable} inputMode="decimal" dir="ltr" value={row.price} onChange={e=>update(i,{price:e.target.value})}/>
     <Select label={tr('التصنيف','Category')} required disabled={!editable} value={row.categoryId} onChange={e=>update(i,{categoryId:e.target.value})}><option value="">{tr('اختر التصنيف','Choose category')}</option>{branchCategories.map(c=><option key={c.id} value={c.id}>{ar?c.name:c.name_en||c.name}</option>)}</Select>
     <div className="min-w-0"><Input label={tr('الباركود','Barcode')} disabled={!editable} inputMode="numeric" dir="ltr" maxLength={40} placeholder={tr('تلقائي','Auto')} value={result?.[i]?.barcode??row.barcode} onChange={e=>update(i,{barcode:e.target.value})}/></div>
     <div className="flex min-h-11 items-end justify-end"><Button type="button" variant="outline" size="sm" disabled={!editable||rows.length===1} onClick={()=>{setRows(old=>old.filter((_,n)=>n!==i));setServerRow(null);}} aria-label={tr(`حذف الصف ${i+1}`,`Remove row ${i+1}`)}><Trash2 className="h-4 w-4"/></Button></div>
     {error&&!result&&(row.name||row.price||row.categoryId||row.barcode||serverRow?.row===i)&&<p role="alert" className="col-span-full text-xs text-ui-danger"><bdi>{i+1}</bdi> · {message(error)}</p>}
    </div>;})}
    <Button type="button" variant="outline" size="sm" disabled={!editable||rows.length>=MAX_MANUAL_ROWS} onClick={()=>setRows(old=>[...old,emptyManualProduct()])}><Plus className="h-4 w-4"/>{tr('إضافة صف','Add row')}</Button>
   </div>
   <div className="shrink-0 space-y-2 border-t border-ui-border bg-ui-surface px-3 py-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3">
    {notice&&<p role="alert" className="text-sm text-ui-danger">{notice}</p>}
    {pending&&!busy&&!result&&<p className="text-xs text-ui-muted">{tr('المحاولة السابقة محفوظة. التحقق بنفس المعرف لا يكرر الأصناف.','Previous request is preserved. Checking the same ID does not duplicate products.')}</p>}
    {result&&<p role="status" className="text-sm font-semibold text-ui-success">{tr('تم حفظ','Saved')} <bdi>{result.length}</bdi> {tr('صنفًا','products')}</p>}
    <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="secondary" disabled={busy} onClick={()=>{if(!lock.current)onClose();}}>{tr('إغلاق','Close')}</Button><Button type="button" disabled={!enabled} onClick={()=>void save()}>{busy?tr('جارٍ الحفظ…','Saving…'):pending?tr('تحقق من المحاولة','Check request'):tr('حفظ كل الأصناف','Save all products')}</Button></div>
   </div>
  </div>
 </Modal>;
}
