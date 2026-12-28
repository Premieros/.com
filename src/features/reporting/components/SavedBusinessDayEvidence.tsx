import { useEffect, useState } from 'react';
import { reporting } from '@/api';
import type { ClosedDayDetailKind, PeriodCloseEvidenceRow } from '@/api/domains/reporting';
import { useLanguage } from '@/context/LanguageContext';
import { ClosedDayDetail, detailKinds, isPeriodCloseEvidence } from './RecordedPeriodCloseEvidence';

/** Open only from a scoped, recorded closed row. Never fetch a current-day report
 * or reconstruct an absent snapshot. All requests use the existing guarded RPCs. */
export function SavedBusinessDayEvidence({ branchId, branchName, day }: { branchId:string; branchName:string; day:string }) {
  const {lang}=useLanguage();
  const ar=lang==='ar';
  const [attempt,setAttempt]=useState(0);
  const [state,setState]=useState<{status:'loading'|'failed'|'missing'|'recorded'; row?:PeriodCloseEvidenceRow}>({status:'loading'});
  const [kind,setKind]=useState<ClosedDayDetailKind>('sale_item');
  useEffect(()=>{
    let active=true;
    setState({status:'loading'});
    void (async()=>{
      try{
        const response=await reporting.getPeriodCloseRecordedEvidence({p_branch_id:branchId,p_from_date:day,p_to_date:day});
        if(!active)return;
        if(response.error||!isPeriodCloseEvidence(response.data,{from:day,to:day}))throw new Error('PERIOD_EVIDENCE_UNAVAILABLE');
        const row=response.data[0];
        setState(row?{status:'recorded',row}:{status:'missing'});
      }catch{if(active)setState({status:'failed'});}
    })();
    return ()=>{active=false;};
  },[branchId,day,attempt]);
  const closeTime=state.row ? new Intl.DateTimeFormat(ar?'ar-EG-u-nu-latn':'en-GB',{
    timeZone:'Africa/Cairo',dateStyle:'medium',timeStyle:'short',
  }).format(new Date(state.row.closed_at)) : '';
  return <section data-testid="saved-business-day-evidence" className="space-y-3" dir={ar?'rtl':'ltr'}>
    <dl className="grid grid-cols-2 gap-2 text-sm">
      <div><dt className="text-ui-muted">{ar?'الفرع':'Branch'}</dt><dd className="font-semibold">{branchName}</dd></div>
      <div><dt className="text-ui-muted">{ar?'يوم العمل':'Business date'}</dt><dd dir="ltr" className="font-semibold text-start">{day}</dd></div>
    </dl>
    {state.status==='loading'&&<p role="status">{ar?'جارٍ تحميل دليل الإقفال المحفوظ…':'Loading saved close evidence…'}</p>}
    {state.status==='failed'&&<div role="alert" className="space-y-2">
      <p>{ar?'تعذّر تحميل دليل الإقفال. لم يُعد حساب التقرير.':'Could not load close evidence. No report was recalculated.'}</p>
      <button type="button" onClick={()=>setAttempt(x=>x+1)} className="rounded-md border border-ui-border px-3 py-2">{ar?'إعادة المحاولة':'Retry'}</button>
    </div>}
    {state.status==='missing'&&<p role="status">{ar?'لا يوجد سجل إقفال مطابق محفوظ. لن تُنشأ بيانات بديلة.':'No matching saved close record. No replacement will be calculated.'}</p>}
    {state.status==='recorded'&&state.row&&<>
      <dl className="text-sm space-y-2">
        <div><dt className="text-ui-muted">{ar?'وقت الإقفال المسجل (القاهرة)':'Recorded close time (Cairo)'}</dt>
          <dd data-testid="saved-day-closed-at" className="font-semibold">{closeTime}</dd></div>
        <div><dt className="text-ui-muted">{ar?'لقطة ملخص الإقفال':'Saved close summary'}</dt>
          <dd data-testid="saved-day-summary-status" className="font-semibold">{state.row.snapshot_available?(ar?'محفوظة':'Recorded'):(ar?'غير متاحة':'Unavailable')}</dd></div>
      </dl>
      <p className="text-xs text-ui-muted">{ar?'لا تُستنتج أوقات الفتح أو أسماء المنفذين أو العملة التاريخية من إعدادات اليوم.':'Opening time, actor names and historical currency are not inferred from current settings.'}</p>
      {!state.row.snapshot_available&&<p role="status">{ar?'الملخص غير محفوظ لهذا الإقفال؛ لن يُعاد حسابه. يمكن طلب التفاصيل المحفوظة إن وجدت.':'The close summary is missing; it will not be recalculated. Saved details can still be requested if recorded.'}</p>}
      <label className="flex flex-col gap-1 text-sm">{ar?'نوع التفاصيل المحفوظة':'Saved detail type'}
        <select value={kind} data-testid="saved-day-detail-kind" onChange={event=>{
          const option=detailKinds.find(x=>x.value===event.target.value);
          if(option)setKind(option.value);
        }} className="rounded-md border border-ui-border bg-ui-surface p-2">
          {detailKinds.map(option=><option key={option.value} value={option.value}>{ar?option.ar:option.en}</option>)}
        </select>
      </label>
      <ClosedDayDetail key={branchId+':'+day+':'+kind} branchId={branchId} day={day} kind={kind} ar={ar}/>
    </>}
  </section>;
}
