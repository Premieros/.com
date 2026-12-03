import { useEffect, useRef, useState } from 'react';
import { reporting } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useCan } from '@/lib/permissions';
import { businessDateISO } from '@/lib/businessTime';
import { formatFinancialCurrency } from '@/lib/format';

interface PeriodRow {
 customer_id: string;
 name: string;
 recorded_opening: number|null;
 period_debit: number;
 period_credit: number;
 period_net: number;
 recorded_closing: number|null;
}
const safeAmount=(value:unknown):value is number=>typeof value==='number' && Number.isFinite(value);
const validRow=(value:unknown):value is PeriodRow=>{
 if (!value||typeof value!=='object') return false;
 const row=value as Record<string,unknown>;
 return typeof row.customer_id==='string' && typeof row.name==='string'
   && (row.recorded_opening===null||safeAmount(row.recorded_opening))
   && (row.recorded_closing===null||safeAmount(row.recorded_closing))
   && safeAmount(row.period_debit)&&safeAmount(row.period_credit)&&safeAmount(row.period_net);
};

export function EmployeeReceivablesPeriodPanel({branchId,currency,onStatement}:{
 branchId:string;currency:string;onStatement:(customerId:string)=>void;
}) {
 const {lang}=useLanguage();
 const {user}=useAuth();
 const can=useCan();
 const t=(ar:string,en:string)=>lang==='ar'?ar:en;
 const allowed=can('accounts.view')&&can('history.unlimited');
 const today=businessDateISO();
 const [from,setFrom]=useState(()=>today.slice(0,8)+'01');
 const [to,setTo]=useState(today);
 const [result,setResult]=useState<{scope:string;rows:PeriodRow[]}>();
 const [pending,setPending]=useState('');
 const [error,setError]=useState('');
 const scope=JSON.stringify([user?.id,branchId,allowed,from,to]);
 const scopeRef=useRef(scope); scopeRef.current=scope;
 const sequence=useRef(0);
 useEffect(()=>()=>{sequence.current++;},[]);
 const valid=!!branchId && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
   && from<=to && to<=today && Date.parse(to)-Date.parse(from)<=366*86400000;
 const rows=result?.scope===scope?result.rows:undefined;
 const money=(n:number|null)=>n===null?t('غير مثبت','Not documented'):formatFinancialCurrency(n,currency,lang);
 async function run() {
  if(!valid||!allowed||pending===scope)return;
  const request=++sequence.current;
  const current=()=>request===sequence.current && scopeRef.current===scope;
  setPending(scope);setResult(undefined);setError('');
  try {
   const {data,error:failure}=await reporting.getEmployeeReceivablesRecordedPeriod({p_branch_id:branchId,p_from_date:from,p_to_date:to});
   if(failure)throw failure;
   const payload=data as {branch_id?:unknown;from_date?:unknown;to_date?:unknown;basis?:unknown;rows?:unknown}|null;
   if(!payload||payload.branch_id!==branchId||payload.from_date!==from||payload.to_date!==to
    ||payload.basis!=='posted_customer_movements_and_legacy_principal'||!Array.isArray(payload.rows)
    ||payload.rows.length>5000||!payload.rows.every(validRow))throw new Error('INVALID_EMPLOYEE_PERIOD');
   if(current())setResult({scope,rows:payload.rows});
  }catch{if(current())setError(scope);}
  finally{if(current())setPending('');}
 }
 if(!allowed)return null;
 return <section className="space-y-3 rounded-xl border border-ui-border bg-ui-surface p-4" aria-label={t('حركة ذمم الموظفين','Employee receivables activity')}>
  <p role="note" className="text-sm text-ui-muted">{t('من قيود الموظفين المسجلة والمبالغ التاريخية المستوردة. لا تشمل معاملات قديمة غير موثقة. عدم توثيق الافتتاحي لا يعني أن الرصيد صفر.','From posted employee entries and imported historical charges. Unrecorded older transactions are not included. An undocumented opening does not mean zero.')}</p>
  <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();void run();}}>
   <label>{t('من تاريخ','From date')} <input type="date" max={today} value={from} onChange={e=>setFrom(e.target.value)}/></label>
   <label>{t('إلى تاريخ','To date')} <input type="date" max={today} value={to} onChange={e=>setTo(e.target.value)}/></label>
   <button type="submit" disabled={!valid||pending===scope}>{t('عرض حركة الفترة','Run period report')}</button>
  </form>
  {!valid&&<p role="status">{t('اختر فترة صحيحة لا تتجاوز سنة حتى اليوم.','Select a valid period of up to a year ending no later than today.')}</p>}
  {pending===scope&&<p role="status">{t('جارٍ تحميل الحركة…','Loading activity…')}</p>}
  {error===scope&&<p role="alert">{t('تعذر تحميل حركة الفترة كاملة.','Could not load the complete period activity.')}</p>}
  {rows&&(rows.length?<div className="overflow-auto"><table className="w-full text-start text-sm">
   <thead><tr>{[t('الموظف','Employee'),t('الافتتاحي المسجل','Recorded opening'),t('مدين الفترة','Period debit'),t('دائن الفترة','Period credit'),t('صافي الحركة','Net activity'),t('الختامي المسجل','Recorded closing')].map(x=><th key={x} scope="col" className="p-2 text-start">{x}</th>)}</tr></thead>
   <tbody>{rows.map(row=><tr key={row.customer_id} className="border-t border-ui-border">
    <th scope="row" className="p-2 text-start"><button type="button" className="text-ui-primary underline" onClick={()=>onStatement(row.customer_id)}>{row.name}</button></th>
    {[row.recorded_opening,row.period_debit,row.period_credit,row.period_net,row.recorded_closing].map((x,i)=><td key={i} className="p-2">{money(x)}</td>)}
   </tr>)}</tbody>
   <tfoot><tr><th scope="row" className="p-2 text-start">{t('إجمالي الفترة','Period totals')}</th>
    <td className="p-2">{money(rows.some(r=>r.recorded_opening===null)?null:rows.reduce((a,r)=>a+(r.recorded_opening??0),0))}</td>
    {(['period_debit','period_credit','period_net'] as const).map(col=><td key={col} className="p-2">{money(rows.reduce((a,r)=>a+r[col],0))}</td>)}
    <td className="p-2">{money(rows.some(r=>r.recorded_closing===null)?null:rows.reduce((a,r)=>a+(r.recorded_closing??0),0))}</td>
   </tr></tfoot>
  </table></div>:<p>{t('لا توجد حسابات موظفين للفرع.','No employee accounts in this branch.')}</p>)}
 </section>;
}
