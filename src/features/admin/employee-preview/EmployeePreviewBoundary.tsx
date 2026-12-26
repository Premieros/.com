import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { Logo } from '@/components/Logo';
import { supabase } from '@/lib/supabase';
import { offlineSyncEngine } from '@/core/offline/syncEngine';
import {
  currentEmployeePreview, employeePreviewLabEnabled, persistEmployeePreview,
  releaseEmployeePreview, type EmployeePreviewRecord,
} from '@/lib/employeePreviewTransport';
import {
  employeePreviewAction, readEmployeeCandidates, readEmployeeCatalog, readEmployeeContext,
  type EmployeeCandidate, type EmployeeContext, type EmployeeProduct, type ImageResetAttempt, resetEmployeeProductImage, type EmployeeStock, readEmployeeStock,
} from './employeePreviewApi';

type Launch = (branchId:string,branchName:string)=>Promise<string|null>;
const LaunchContext=createContext<Launch|null>(null);
export function useEmployeePreviewLauncher(){return useContext(LaunchContext);}

export function EmployeePreviewBoundary({children}:{children:ReactNode}) {
  if(!employeePreviewLabEnabled) return <>{children}</>;
  return <EnabledEmployeePreviewBoundary>{children}</EnabledEmployeePreviewBoundary>;
}

function EnabledEmployeePreviewBoundary({children}:{children:ReactNode}) {
  const {user,session,loading}=useAuth();
  const [record,setRecord]=useState<EmployeePreviewRecord|null>(currentEmployeePreview);
  const update=useCallback((next:EmployeePreviewRecord)=>{
    persistEmployeePreview(next);
    setRecord(next);
  },[]);
  const release=useCallback(()=>{
    releaseEmployeePreview();
    // Resume on a known non-operational route, not a pending or changed form.
    window.location.hash='#/dashboard';
    setRecord(null);
  },[]);
  const launch=useCallback<Launch>(async(branchId,branchName)=>{
    if(currentEmployeePreview() || !user?.id || user.role!=='super_admin' || session?.user.id!==user.id) return 'SUPER_ADMIN_ONLY';
    try {
      await offlineSyncEngine.refreshPendingCount();
      const status=offlineSyncEngine.getStatus();
      if(status.isSyncing || status.pendingCount!==0) return 'PENDING_OFFLINE_WORK';
      // Activate fail-closed transport before unmounting ordinary operations.
      update({actorId:user.id,branchId,branchName});
      try { await supabase.removeAllChannels(); } catch { /* disconnect below regardless */ }
      supabase.realtime.disconnect();
      return null;
    } catch { return 'PREVIEW_ENTRY_UNAVAILABLE'; }
  },[user,session?.user.id,update]);

  if(record) {
    const actorReady=!loading && user?.id===record.actorId && user.role==='super_admin' && session?.user.id===record.actorId;
    return <EmployeePreviewScreen record={record} actorReady={actorReady} actorLoading={loading}
      actorName={actorReady ? (user?.full_name || user?.email || '') : ''}
      update={update} release={release}/>;
  }
  return <LaunchContext.Provider value={launch}>{children}</LaunchContext.Provider>;
}

const button='min-h-11 rounded-xl border border-ui-border bg-ui-surface px-4 py-2 text-sm font-semibold hover:bg-ui-page-alt disabled:cursor-not-allowed disabled:opacity-50';
const primary='min-h-11 rounded-xl bg-ui-primary px-4 py-2 text-sm font-semibold text-ui-primary-fg hover:bg-ui-primary-hover disabled:cursor-not-allowed disabled:opacity-50';
function EmployeePreviewScreen({record,actorReady,actorLoading,actorName,update,release}:{
  record:EmployeePreviewRecord; actorReady:boolean; actorLoading:boolean; actorName:string;
  update:(record:EmployeePreviewRecord)=>void; release:()=>void;
}) {
  const {lang,dir}=useLanguage();
  const ar=lang==='ar';
  const [employees,setEmployees]=useState<EmployeeCandidate[]>([]);
  const [staffOffset,setStaffOffset]=useState(0);
  const [context,setContext]=useState<EmployeeContext|null>(null);
  const [products,setProducts]=useState<EmployeeProduct[]>([]);
  const [productOffset,setProductOffset]=useState(0);
  const [catalogLoaded,setCatalogLoaded]=useState(false);
  const [stock,setStock]=useState<EmployeeStock[]>([]);
  const [stockLoaded,setStockLoaded]=useState(false);
  const [stockOffset,setStockOffset]=useState(0);
  const [busy,setBusy]=useState(false);
  const pendingKey='premier_employee_image_attempt_v1:'+record.previewId;
  const [imageAttempt,setImageAttempt]=useState<ImageResetAttempt|null>(null);
  const [imageSaved,setImageSaved]=useState(false);
  useEffect(()=>{
    setImageSaved(false);
    if(!record.previewId){setImageAttempt(null);return;}
    try{
      const raw=sessionStorage.getItem(pendingKey), value=raw?JSON.parse(raw) as ImageResetAttempt:null;
      setImageAttempt(value&&typeof value.id==='string'&&typeof value.productId==='string'&&[value.x,value.y,value.zoom].every(Number.isFinite)?value:null);
    }catch{setImageAttempt(null);}
  },[pendingKey,record.previewId]);

  const [error,setError]=useState<string|null>(null);
  const pending=useRef(false);
  const mounted=useRef(true);
  const closeRequested=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
  const wipe=useCallback(()=>{
    setContext(null);setProducts([]);setCatalogLoaded(false);setProductOffset(0);setStock([]);setStockLoaded(false);setStockOffset(0);
  },[]);
  const run=useCallback(async(work:()=>Promise<void>)=>{
    if(pending.current || !mounted.current) return;
    pending.current=true;setBusy(true);setError(null);
    try { await work(); }
    catch(e){if(mounted.current){wipe();setEmployees([]);setError(e instanceof Error?e.message:'PREVIEW_CONNECTION_UNCONFIRMED');}}
    finally {pending.current=false;if(mounted.current)setBusy(false);}
  },[wipe]);
  const list=useCallback((offset:number)=>run(async()=>{
    if(!actorReady || record.employeeId) throw Error('AUTH_SESSION_INVALID');
    const result=await employeePreviewAction('list',record,offset);
    if(mounted.current){setEmployees(readEmployeeCandidates(result));setStaffOffset(offset);}
  }),[actorReady,record,run]);
  const begin=useCallback((employeeId?:string)=>run(async()=>{
    if(!actorReady) throw Error('AUTH_SESSION_INVALID');
    const next=record.employeeId ? record : {...record, employeeId:employeeId!,requestId:crypto.randomUUID()};
    if(!next.employeeId || !next.requestId) throw Error('INVALID_REQUEST');
    // Persist request id before sending. A lost response cannot lead to a new
    // preview: retry the same begin or revoke by request id.
    if(!record.employeeId) update(next);
    const started=await employeePreviewAction('begin',next);
    if(mounted.current) update({...next,previewId:started.preview_id!});
  }),[actorReady,record,run,update]);
  const verify=useCallback((load=false)=>run(async()=>{
    if(!actorReady || !record.previewId || !navigator.onLine) throw Error('AUTH_SESSION_INVALID');
    const verified=readEmployeeContext(await employeePreviewAction('context',record));
    if(!mounted.current || closeRequested.current || !navigator.onLine || document.hidden){wipe();return;}
    if(Date.parse(verified.expires_at)<=Date.now()) throw Error('PREVIEW_EXPIRED');
    setContext(verified);
    if(!verified.catalog_allowed){setProducts([]);setCatalogLoaded(false);setProductOffset(0);}
    if(!verified.stock_allowed){setStock([]);setStockLoaded(false);setStockOffset(0);}
    if(load&&verified.catalog_allowed){
      const result=readEmployeeCatalog(await employeePreviewAction('catalog',record,0));
      if(mounted.current && !closeRequested.current && navigator.onLine && !document.hidden){setProducts(result);setCatalogLoaded(true);setProductOffset(0);}
    }
    if(load&&verified.stock_allowed){
      const result=readEmployeeStock(await employeePreviewAction('stock',record,0),record.branchId);
      if(mounted.current&&!closeRequested.current&&navigator.onLine&&!document.hidden){setStock(result);setStockLoaded(true);setStockOffset(0);}
    }
  }),[actorReady,record,run,wipe]);
  const readCatalog=(offset:number)=>run(async()=>{
    if(!actorReady || !context?.catalog_allowed || !record.previewId || !navigator.onLine) throw Error('PREVIEW_ACCESS_DENIED');
    if(Date.parse(context.expires_at)<=Date.now()) throw Error('PREVIEW_EXPIRED');
    const result=readEmployeeCatalog(await employeePreviewAction('catalog',record,offset));
    if(mounted.current && !closeRequested.current && navigator.onLine && !document.hidden){setProducts(result);setCatalogLoaded(true);setProductOffset(offset);}
  });
  const readStock=(offset:number)=>run(async()=>{
    if(!actorReady||!context?.stock_allowed||!navigator.onLine||document.hidden||closeRequested.current||Date.parse(context.expires_at)<=Date.now())throw Error('PREVIEW_ACCESS_DENIED');
    const result=readEmployeeStock(await employeePreviewAction('stock',record,offset),record.branchId);
    if(mounted.current&&!closeRequested.current&&navigator.onLine&&!document.hidden){setStock(result);setStockLoaded(true);setStockOffset(offset);}
  });
  const resetImage=(product?:EmployeeProduct)=>run(async()=>{
    if(!actorReady||!record.previewId||!navigator.onLine||document.hidden||closeRequested.current)throw Error('AUTH_SESSION_INVALID');
    const verified=readEmployeeContext(await employeePreviewAction('context',record));
    if(!verified.catalog_allowed||!verified.permissions.includes('products.edit'))throw Error('EMPLOYEE_PERMISSION_REQUIRED');
    if(!mounted.current||!navigator.onLine||document.hidden||closeRequested.current){wipe();return;}
    const attempt=imageAttempt??(product?.has_image?{id:crypto.randomUUID(),productId:product.id,x:product.image_position_x,y:product.image_position_y,zoom:product.image_zoom}:null);
    if(!attempt||![attempt.x,attempt.y,attempt.zoom].every(Number.isFinite))throw Error('INVALID_REQUEST');
    if(!imageAttempt){sessionStorage.setItem(pendingKey,JSON.stringify(attempt));setImageAttempt(attempt);}
    setImageSaved(false);
    // Do not retry automatically or issue a new ID when result is uncertain.
    await resetEmployeeProductImage(record,attempt);
    sessionStorage.removeItem(pendingKey);setImageAttempt(null);
    if(!mounted.current||!navigator.onLine||document.hidden||closeRequested.current){wipe();return;}
    setImageSaved(true);setContext(verified);
    const fresh=readEmployeeCatalog(await employeePreviewAction('catalog',record,productOffset));
    if(!mounted.current||!navigator.onLine||document.hidden||closeRequested.current){wipe();return;}
    setProducts(fresh);setCatalogLoaded(true);
  });
  const end=()=>run(async()=>{
    closeRequested.current=true;wipe();setEmployees([]);
    if(record.requestId) await employeePreviewAction('end',record);
    sessionStorage.removeItem(pendingKey);
    if(mounted.current) release();
  });
  const signOut=()=>run(async()=>{
    closeRequested.current=true;wipe();
    const {error:signOutError}=await supabase.auth.signOut({scope:'local'});
    if(signOutError) throw Error('PREVIEW_SIGNOUT_NOT_CONFIRMED');
    const {data}=await supabase.auth.getSession();
    if(data.session) throw Error('PREVIEW_SIGNOUT_NOT_CONFIRMED');
    if(mounted.current) release();
  });
  // Load once per persistent record/verified actor. Pending begin survives a
  // reload and waits for an explicit retry or return, not a guessed success.
  useEffect(()=>{
    if(!actorReady){wipe();return;}
    if(record.previewId) void verify(true);
    else if(!record.employeeId) void list(0);
  },[actorReady,record,list,verify,wipe]);
  useEffect(()=>{
    if(!actorReady || !record.previewId) return;
    const timer=window.setInterval(()=>{if(!closeRequested.current) void verify(false);},10000);
    const hide=()=>{
      if(document.hidden) wipe();
      else if(!closeRequested.current) void verify(false);
    };
    const offline=()=>{wipe();setError('PREVIEW_CONNECTION_UNCONFIRMED');};
    window.addEventListener('offline',offline);
    document.addEventListener('visibilitychange',hide);
    return()=>{window.clearInterval(timer);window.removeEventListener('offline',offline);document.removeEventListener('visibilitychange',hide);};
  },[actorReady,record.previewId,verify,wipe]);
  useEffect(()=>{
    if(!context) return;
    const timeout=window.setTimeout(()=>{wipe();setError('PREVIEW_EXPIRED');},Math.max(0,Date.parse(context.expires_at)-Date.now()));
    return()=>window.clearTimeout(timeout);
  },[context,wipe]);

  const message=(code:string)=>{
    const messages:Record<string,[string,string]>={
      IMAGE_RESULT_UNCONFIRMED:['نتيجة ضبط الصورة غير مؤكدة. تحقق بنفس الطلب دون تكرار العملية.','Image adjustment is unconfirmed. Verify the same request; do not repeat it.'],
      PRODUCT_ACCESS_OR_VERSION_CHANGED:['تغيرت بيانات الصورة أو لم يعد الصنف متاحًا. راجع الكتالوج.','Image changed or product unavailable. Review the catalog.'],
      PREVIEW_EXPIRED:['انتهت مهلة المعاينة. ارجع لحسابك أولًا.','Preview expired. Return to your account first.'],
      PREVIEW_CLOSED:['تم إلغاء المعاينة. ارجع لحسابك.','The preview has been revoked. Return to your account.'],
      EMPLOYEE_NOT_ALLOWED:['لم يعد الموظف صالحًا لهذا الفرع.','This employee is no longer allowed in this branch.'],
      EMPLOYEE_PERMISSION_REQUIRED:['صلاحية الموظف لا تسمح بهذه العملية.','The employee does not have this permission.'],
      MODULE_UNAVAILABLE:['هذه الوحدة غير متاحة في الفرع.','This module is unavailable.'],
      AUTH_SESSION_INVALID:['تعذر التحقق من جلسة المدير. لم تُعرض بيانات الموظف.','Administrator session could not be verified. No employee data was shown.'],
    };
    return (messages[code]??['تعذّر تأكيد حالة المعاينة. أعد التحقق أو الرجوع دون إعادة أي عملية غير مؤكدة.','Preview status could not be confirmed. Verify again or return without repeating an unconfirmed action.'])[ar?0:1];
  };
  const validContext=actorReady && context && !error && !closeRequested.current && Date.parse(context.expires_at)>Date.now();
  return <main dir={dir} data-testid="employee-preview-screen" className="min-h-screen bg-ui-page text-ui-text px-3 py-4 sm:px-6">
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ui-border bg-ui-surface p-4">
        <Logo variant="horizontal" size={36} showTagline={false}/>
        <button type="button" data-testid="employee-preview-return" className={primary} disabled={busy || !actorReady}
          onClick={end}>{ar?'رجوع إلى حساب المدير':'Return to administrator'}</button>
      </header>
      <section data-testid="employee-preview-banner" className="rounded-2xl border border-ui-warning bg-ui-warning-soft p-4">
        <h1 className="text-lg font-extrabold">{ar?'معاينة موظف | تشغيل محدود':'Employee preview | Limited operation'}</h1>
        <p className="mt-1 text-sm">{ar?'الفرع المحدد':'Selected branch'}: <strong>{record.branchName||record.branchId}</strong></p>
        <p className="mt-1 text-sm">{ar?'المدير الفعلي':'Actual administrator'}: <strong>{actorName||'—'}</strong></p>
        {validContext&&<p className="mt-1 text-sm" data-testid="employee-preview-identity">{ar?'الموظف الفعلي للصلاحيات':'Effective employee'}: <strong>{context.full_name||context.employee_id}</strong> · {context.role}</p>}
        <p className="mt-2 text-sm">{ar?'نسخة مختبرية: الكتالوج وأرصدة المخزون للقراءة فقط باستثناء إعادة ضبط عرض الصورة إذا سمحت صلاحية الموظف. لا بيع أو دفع أو طباعة أو تعديلات أخرى.':'Lab only: read-only catalog and stock balances except resetting image presentation when the employee has permission. No other edits, sales, payments or printing.'}</p>
      </section>
      {actorLoading&&<p role="status">{ar?'جاري التحقق من حساب المدير…':'Verifying administrator…'}</p>}
      {!actorLoading&&!actorReady&&<section className="rounded-xl border border-ui-border bg-ui-surface p-4">
        <p role="alert">{ar?'الجلسة الأصلية غير مؤكدة. المعاينة مغلقة أمام كل البيانات.':'Original session unverified. All preview data is blocked.'}</p>
        <button className={button} type="button" onClick={signOut} disabled={busy}>{ar?'تسجيل الخروج الآمن':'Sign out safely'}</button>
      </section>}
      {error&&<p role="alert" data-testid="employee-preview-error" className="rounded-xl border border-ui-danger bg-ui-danger-soft p-3 text-ui-danger">{message(error)}</p>}
      {actorReady&&!record.employeeId&&<section className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <h2 className="mb-3 text-lg font-bold">{ar?'اختر موظفًا من الفرع':'Choose a branch employee'}</h2>
        <div className="grid gap-2">
          {employees.map(e=><button key={e.employee_id} type="button" className={button+' text-start'}
            data-testid={'employee-pick-'+e.employee_id} disabled={busy} onClick={()=>void begin(e.employee_id)}>
            {e.full_name||e.employee_id} <span className="text-xs text-ui-muted">{e.role_name}</span>
          </button>)}
          {!busy&&!employees.length&&!error&&<p>{ar?'لا يوجد موظفون متاحون.':'No eligible employees.'}</p>}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={button} type="button" disabled={busy||staffOffset===0} onClick={()=>void list(Math.max(0,staffOffset-20))}>{ar?'السابق':'Previous'}</button>
          <button className={button} type="button" disabled={busy||employees.length<20} onClick={()=>void list(staffOffset+20)}>{ar?'التالي':'Next'}</button>
          <button className={button} type="button" disabled={busy} onClick={()=>void list(staffOffset)}>{ar?'تحديث':'Refresh'}</button>
        </div>
      </section>}
      {actorReady&&record.employeeId&&!record.previewId&&<section className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <p>{ar?'جارٍ تأكيد طلب بدء المعاينة. يمكن تكرار نفس الطلب أو الرجوع دون إصدار جلسة جديدة.':'Confirming the same start request. Retry or return; no replacement session is issued.'}</p>
        <button className={button} disabled={busy||closeRequested.current} type="button" onClick={()=>void begin()}>{ar?'تحقق من نفس الطلب':'Retry same request'}</button>
      </section>}
      {actorReady&&record.previewId&&<section className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">{ar?'كتالوج الفرع':'Branch catalog'}</h2>
          <button className={button} disabled={busy||closeRequested.current} data-testid="employee-preview-refresh" type="button" onClick={()=>void verify(true)}>{ar?'تحقق وتحديث':'Verify and refresh'}</button>
        </div>
        {validContext&&!context.catalog_allowed&&<p data-testid="employee-preview-catalog-denied" className="mt-3">{ar?'صلاحيات هذا الموظف أو الوحدات المتاحة لا تسمح بعرض الكتالوج.':'Catalog is not available with this employee’s permissions or module access.'}</p>}
        {imageSaved&&<p data-testid="employee-image-saved" role="status">{ar?'تم تأكيد إعادة ضبط الصورة.':'Image reset confirmed.'}</p>}
        {imageAttempt&&<div className="mt-3 border border-ui-warning rounded-xl p-3">
          <p>{ar?'هناك طلب تعديل صورة لم يتم تأكيد نتيجته.':'An image adjustment result is not confirmed.'}</p>
          <button type="button" className={button} data-testid="employee-image-retry" disabled={busy||!actorReady||closeRequested.current} onClick={()=>void resetImage()}>{ar?'تحقق من نفس الطلب':'Verify same request'}</button>
        </div>}
        {validContext&&context.catalog_allowed&&catalogLoaded&&<div data-testid="employee-preview-catalog" className="mt-3 space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] border-collapse text-sm text-start">
              <thead className="bg-ui-page-alt"><tr>{[ar?'الصنف':'Product','SKU',ar?'الباركود':'Barcode',ar?'سعر البيع':'Sale price',ar?'عرض الصورة':'Image view'].map(h=><th key={h} className="p-2 text-start">{h}</th>)}</tr></thead>
              <tbody>{products.map(p=><tr key={p.id} className="border-b border-ui-border">
                <td className="p-2">{p.name}</td><td className="p-2">{p.sku||'—'}</td><td className="p-2">{p.barcode||'—'}</td><td className="p-2">{p.sale_price}</td>
                <td className="p-2">{p.has_image&&context.permissions.includes('products.edit')&&
                  <button type="button" className={button} data-testid={'employee-image-reset-'+p.id} disabled={busy||!!imageAttempt||(p.image_position_x===0&&p.image_position_y===0&&p.image_zoom===1)}
                    onClick={()=>void resetImage(p)}>{ar?'إعادة ضبط عرض الصورة':'Reset image view'}</button>}</td></tr>)}</tbody>
            </table>
          </div>
          {!products.length&&<p>{ar?'لا توجد أصناف في هذه الصفحة.':'No products on this page.'}</p>}
          <div className="flex gap-2">
            <button className={button} type="button" disabled={busy||productOffset===0} onClick={()=>void readCatalog(Math.max(0,productOffset-20))}>{ar?'السابق':'Previous'}</button>
            <button className={button} type="button" disabled={busy||products.length<20} onClick={()=>void readCatalog(productOffset+20)}>{ar?'التالي':'Next'}</button>
          </div>
        </div>}
        {!validContext&&<p className="mt-3">{ar?'البيانات مخفية حتى التحقق من صلاحية المعاينة.':'Data stays hidden until the preview is verified.'}</p>}
      </section>}
      {actorReady&&record.previewId&&<section className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <h2 className="text-lg font-bold">{ar?'أرصدة المخزون الحالية':'Current stock balances'}</h2>
        {validContext&&!context.stock_allowed&&<p data-testid="employee-stock-denied">{ar?'صلاحيات الموظف أو وحدات الفرع لا تسمح بالأرصدة.':'Stock balances are unavailable with this employee’s access.'}</p>}
        {validContext&&context.stock_allowed&&stockLoaded&&<div data-testid="employee-stock-balances" className="overflow-x-auto">
          <table className="w-full min-w-[650px] text-sm"><thead><tr>{[ar?'الصنف':'Item',ar?'النوع':'Type',ar?'المخزن':'Warehouse',ar?'الرصيد':'Balance',ar?'تكلفة الوحدة':'Unit cost',ar?'قيمة المخزون':'Stock value',ar?'سعر البيع':'Sale price'].map(h=><th className="p-2 text-start" key={h}>{h}</th>)}</tr></thead>
          <tbody>{stock.map(r=><tr key={[r.item_type,r.item_id,r.warehouse_id].join(':')} className="border-b border-ui-border"><td className="p-2">{r.item_name}</td><td className="p-2">{r.item_type}</td><td className="p-2">{r.warehouse_name||r.warehouse_id}</td><td className="p-2">{r.quantity}</td><td className="p-2">{r.cost_source==='unknown'&&r.quantity!==0?'—':r.unit_cost}</td><td className="p-2">{r.cost_source==='unknown'&&r.quantity!==0?'—':r.current_stock_value}</td><td className="p-2">{r.item_type==='raw'?'—':r.sale_price}</td></tr>)}</tbody></table>
          {!stock.length&&<p>{ar?'لا توجد أرصدة مطابقة.':'No matching balances.'}</p>}
          <div className="flex gap-2"><button type="button" className={button} disabled={busy||stockOffset===0} onClick={()=>void readStock(stockOffset-20)}>{ar?'السابق':'Previous'}</button><button type="button" className={button} disabled={busy||stock.length<20} onClick={()=>void readStock(stockOffset+20)}>{ar?'التالي':'Next'}</button></div>
        </div>}
      </section>}
      {busy&&<p role="status">{ar?'جاري التحقق…':'Verifying…'}</p>}
    </div>
  </main>;
}
