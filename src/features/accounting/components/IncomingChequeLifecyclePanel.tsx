import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/Button';
import type { IncomingChequeRow } from '../services/incomingChequeRead';
import { lifecyclePayload, parseLifecycleChoicePage, pendingReturnPayload, type LifecycleChoiceAction, type LifecycleChoiceLoader, type LifecycleChoicePage } from '../services/incomingChequeLifecycle';
import type { LifecycleSubmit } from './IncomingChequeRecoveryPanel';

type Action = LifecycleChoiceAction | 'return_pending';
// An opt-in pilot only. The parent owns the persistent attempt lock. All
// selected IDs must originate in the verified branch/instrument/action page.
export function IncomingChequeLifecyclePanel({branch,ar,rows,load,submit,busy}:{
 branch:string; ar:boolean; rows:IncomingChequeRow[]; load:LifecycleChoiceLoader; submit:LifecycleSubmit; busy:boolean;
}) {
 const [instrumentId,setInstrumentId]=useState('');
 const [action,setAction]=useState<Action>('clear');
 const [cursor,setCursor]=useState<string|null>(null);
 const [page,setPage]=useState<LifecycleChoicePage|null>(null);
 const [selected,setSelected]=useState('');
 const [reason,setReason]=useState('');
 const [loading,setLoading]=useState(false);
 const [failed,setFailed]=useState(false);
 const [retry,setRetry]=useState(0);
 const generation=useRef(0);
 const row=rows.find(r=>r.id===instrumentId&&r.branch_id===branch&&r.state!=='returned');
 useEffect(()=>{
  const current=++generation.current;
  setPage(null);setSelected('');setFailed(false);setLoading(false);
  if(!row||action==='return_pending'||(action==='clear'?row.state!=='pending':row.state!=='cleared'))return;
  setLoading(true);
  void (async()=>{
   try {
    const verified=parseLifecycleChoicePage(await load(branch,row.id,action,cursor),branch,row,action,cursor);
    if(current!==generation.current)return;
    if(!verified)setFailed(true);else setPage(verified);
   }catch{if(current===generation.current)setFailed(true)}
   finally{if(current===generation.current)setLoading(false)}
  })();
  return()=>{generation.current++};
 },[branch,row,action,cursor,load,retry]);
 const payload=row?(action==='return_pending'?pendingReturnPayload(branch,row,reason):lifecyclePayload(branch,row,action,selected,page,reason)):null;
 const label=(a:string,b:string)=>ar?a:b;
 return <section aria-label={label('إجراء الشيك التجريبي','Cheque lifecycle pilot')} className="space-y-3 rounded-lg border border-ui-border p-3">
  <p className="text-xs">{label('تشغيل تجريبي مصرح به؛ تُحفظ المحاولة قبل الإرسال، ولا تتكرر عند انقطاع الاتصال.','Opt-in pilot. The operation is retained before submission and never replayed after a lost response.')}</p>
  <label className="block">{label('الشيك','Cheque')}
   <select aria-label={label('الشيك','Cheque')} className="w-full rounded border border-ui-border p-2" disabled={busy} value={instrumentId} onChange={e=>{
    const id=e.target.value; const next=rows.find(r=>r.id===id);setInstrumentId(id);setAction(next?.state==='cleared'?'return_cleared':'clear');setCursor(null);setPage(null);setSelected('');setReason('');
   }}>
    <option value="">{label('اختر الشيك','Select cheque')}</option>
    {rows.filter(r=>r.branch_id===branch&&r.state!=='returned').map(r=><option key={r.id} value={r.id}>{r.instrument_number} · {r.amount}</option>)}
   </select>
  </label>
  {row&&<><label className="block">{label('الإجراء','Action')}
   <select aria-label={label('الإجراء','Action')} className="w-full rounded border border-ui-border p-2" disabled={busy} value={action} onChange={e=>{
    const a=e.target.value as Action;setAction(a);setCursor(null);setPage(null);setSelected('');setReason('');
   }}>
    {row.state==='pending'?<><option value="clear">{label('تحصيل','Clear')}</option><option value="return_pending">{label('ارتداد قبل التحصيل','Return pending')}</option></>:<option value="return_cleared">{label('ارتداد بعد التحصيل','Return cleared')}</option>}
   </select></label>
   {action!=='return_pending'&&<>
    {loading&&<p role="status">{label('جاري التحقق من الخيارات...','Loading verified choices...')}</p>}
    {failed&&<p role="alert">{label('تعذر التحقق من الخيارات لهذا الفرع.','Could not verify choices for this branch.')} <Button size="sm" variant="outline" disabled={busy} onClick={()=>setRetry(x=>x+1)}>{label('إعادة قراءة','Retry read')}</Button></p>}
    {page&&<><label className="block">{action==='clear'?label('حساب البنك','Bank account'):label('حركة كشف البنك','Bank statement line')}
     <select aria-label={action==='clear'?label('حساب البنك','Bank account'):label('حركة كشف البنك','Bank statement line')} className="w-full rounded border border-ui-border p-2" disabled={busy} value={selected} onChange={e=>setSelected(e.target.value)}>
      <option value="">{label('اختر','Select')}</option>{page.rows.map(v=><option key={v.id} value={v.id}>{v.label}{'statement_date' in v?' · '+v.statement_date+' · '+v.amount:''}</option>)}
     </select></label>
     {page.rows.length===0&&<p>{label('لا توجد خيارات مطابقة.','No matching choices.')}</p>}
     {cursor&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>{setPage(null);setSelected('');setCursor(null)}}>{label('أول صفحة','First page')}</Button>}
     {page.next_id&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>{setSelected('');setCursor(page.next_id);setPage(null)}}>{label('التالي','Next choices')}</Button>}
    </>}
   </>}
   {action!=='clear'&&<label className="block">{label('سبب الارتداد','Return reason')}<input aria-label={label('سبب الارتداد','Return reason')} className="w-full rounded border border-ui-border p-2" maxLength={250} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/></label>}
   <Button disabled={busy||loading||!payload} onClick={()=>{if(payload)void submit(row.id,action,payload)}}>{label('تسجيل الإجراء','Submit cheque action')}</Button>
  </>}
 </section>
}