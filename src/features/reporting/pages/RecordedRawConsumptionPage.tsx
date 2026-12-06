import { useEffect, useRef, useState } from 'react';
import { reporting } from '@/api';
import type { RecordedRawConsumption } from '@/api/domains/reporting';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useSettings } from '@/context/SettingsContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranches } from '@/hooks/useBranches';
import { useCan } from '@/lib/permissions';
import { businessDateISO } from '@/lib/businessTime';
import { exportToExcelAdvanced } from '@/lib/excel';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import type { MonthReviewPeriod } from '../monthCloseReview';

const pageSize=100;
const exportLimit=5000;
type Snapshot={key:string;page:number;report:RecordedRawConsumption};
const isIsoDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const validDate = (date?: string | null) => isIsoDate(date) ? date : businessDateISO();

function hasRecordedValues(rows: RecordedRawConsumption['rows']): boolean {
  const materialIds = new Set<string>();
  return rows.every(row => {
    if (!row || typeof row.raw_material_id !== 'string' || materialIds.has(row.raw_material_id)
      || typeof row.raw_material_name !== 'string' || typeof row.raw_material_code !== 'string'
      || typeof row.unit_name !== 'string'
      || ![row.consumed_quantity, row.returned_quantity, row.net_quantity, row.consumption_value].every(Number.isFinite)
      || !Number.isSafeInteger(row.zero_cost_movements) || row.zero_cost_movements < 0) return false;
    materialIds.add(row.raw_material_id);
    return true;
  });
}

export function RecordedRawConsumptionPage({initialFrom,initialTo,evidence,autoRun=false}:{
 initialFrom?:string|null; initialTo?:string|null; autoRun?:boolean;
 evidence?: { branchId:string; period:MonthReviewPeriod };
}) {
 const {lang}=useLanguage(); const {user}=useAuth(); const activeBranch=useBranchFilter(); const branch=evidence?.branchId ?? activeBranch;
 const {effectiveSettings}=useSettings(); const currency=effectiveSettings(branch)?.currency || 'EGP';
 const {branches}=useBranches(); const branchName=branches.find(candidate=>candidate.id===branch)?.name;
 const can=useCan();
 const fullHistory=can('history.unlimited');
 const allowed=can('reports.view')&&can('reports.costing')&&(!evidence||fullHistory); const canExport=can('reports.export');
 const [fromInput,setFrom]=useState(()=>validDate(initialFrom)); const [toInput,setTo]=useState(()=>validDate(initialTo));
 const from=evidence?.period.from ?? fromInput; const to=evidence?.period.to ?? toInput;
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
 const [pending,setPending]=useState<string|null>(null);
 const [error,setError]=useState<{key:string;text:string}|null>(null);
 const key=JSON.stringify([user?.id,branch,fullHistory,allowed,canExport,from,to]);
 const active=useRef(key); active.current=key;
 const request=useRef(0);
 const result=snapshot?.key===key?snapshot:null;
 const busy=pending===key;
 const tr=(ar:string,en:string)=>lang==='ar'?ar:en;
 const valid=!!branch&&from<=to&&Number.isFinite(Date.parse(to)-Date.parse(from))&&Date.parse(to)-Date.parse(from)<=366*86_400_000;
 const columns=[
  tr('الخامة','Material'),tr('الكود','Code'),tr('الوحدة','Unit'),tr('المستهلك','Issued quantity'),
  tr('المرتجع والإلغاء','Returned and voided quantity'),tr('صافي الكمية','Net quantity'),tr('صافي التكلفة المسجلة','Net recorded cost'),
 ];
 const records=(rows:RecordedRawConsumption['rows'])=>rows.map(row=>Object.fromEntries(columns.map((c,i)=>[c,
  [row.raw_material_name,row.raw_material_code,row.unit_name,row.consumed_quantity,row.returned_quantity,row.net_quantity,row.consumption_value][i]
 ])));
 const formatNumber=new Intl.NumberFormat(lang,{maximumFractionDigits:4});
 const formatCost=new Intl.NumberFormat(lang,{minimumFractionDigits:2,maximumFractionDigits:2});
 const title=tr('صافي استهلاك الخامات المسجل','Recorded net raw consumption');
 const sourceNote=tr('من حركات المخزون المسجلة؛ تُخصم المرتجعات وإلغاءات المطبخ، ولا يشمل الهالك المستقل. التكلفة الصفرية تبقى كما سُجلت.','From recorded stock movements, net of returns and kitchen voids; standalone waste is excluded. Recorded zero costs remain zero.');
 async function fetchPage(page:number,size:number) {
  if(!branch) throw new Error('BRANCH_ACCESS_DENIED');
  const {data,error}=await reporting.getRecordedRawConsumptionReport({p_branch_id:branch,p_from_date:from,p_to_date:to,p_page:page,p_page_size:size});
  if(error)throw error;
  if(!data||data.branch_id!==branch||data.pricing_basis!=='recorded_ledger'||!Array.isArray(data.rows)||!Number.isSafeInteger(data.summary?.count)||data.summary.count<0||!Number.isFinite(data.summary.total)||typeof data.summary.fingerprint!=='string'||!/^[a-f0-9]{32}$/.test(data.summary.fingerprint)) throw new Error('REPORT_SOURCE_INVALID');
  if (typeof data.history_unlimited !== 'boolean' || !isIsoDate(data.from) || !isIsoDate(data.to)
    || data.from < from || data.to > to || data.from > data.to
    || !Number.isSafeInteger(data.summary.zero_cost_movements) || data.summary.zero_cost_movements < 0
    || !hasRecordedValues(data.rows)) throw new Error('REPORT_SOURCE_INVALID');
  if(evidence&&(!data.history_unlimited||data.from!==from||data.to!==to))throw new Error('REPORT_SOURCE_INVALID');
  if(data.rows.length!==Math.max(0,Math.min(size,data.summary.count-page*size))) throw new Error('REPORT_SOURCE_INVALID');
  return data;
 }
 async function run(page=0,asExcel=false) {
  if(!allowed||!valid||busy||(asExcel&&(!canExport||!result)))return;
  const id=++request.current;
  const live=()=>id===request.current&&active.current===key;
  setPending(key);setError(null);
  try {
   if(asExcel&&result) {
    if(result.report.summary.count>exportLimit) throw new Error(tr('النتيجة أكبر من ٥٠٠٠ خامة؛ قلّل الفترة قبل التصدير.','Over 5,000 materials; narrow the period to export.'));
    const all=await fetchPage(0,Math.max(1,result.report.summary.count));
    if(!live())return;
    if(all.from!==result.report.from||all.to!==result.report.to||all.history_unlimited!==result.report.history_unlimited||JSON.stringify(all.summary)!==JSON.stringify(result.report.summary))throw new Error(tr('تغيرت البيانات؛ اعرض التقرير مرة أخرى.','Data changed; run the report again.'));
    await exportToExcelAdvanced({data:records(all.rows),columns,filename:`recorded_raw_consumption_${all.from}_${all.to}`,sheetName:'Recorded consumption',title,
     subtitle:[branchName, `${all.from} — ${all.to}`, currency].filter(Boolean).join(' · '),sourceNote:sourceNote+(all.history_unlimited?'':tr(' الفترة قد تتضمن نتائج جزئية حسب صلاحية التاريخ.',' History visibility may make the period partial.')),
     currencyColumns:[columns[6]],totalRow:{[columns[0]]:tr('الإجمالي','Total'),[columns[6]]:all.summary.total},lang});
   } else {
    const report=await fetchPage(page,pageSize);
    if(live())setSnapshot({key,page,report});
   }
  } catch (failure) {
   if(live()) {
    if(!asExcel)setSnapshot(null);
    setError({key,text:userFacingErrorMessage(failure,lang)});
   }
  } finally { if(id===request.current)setPending(null); }
 }
 const firstRun = useRef(false);
 useEffect(() => {
  if (firstRun.current || !autoRun || !allowed || !valid || !isIsoDate(initialFrom) || !isIsoDate(initialTo)) return;
  firstRun.current = true;
  void run();
  // The deep link executes once after the selected branch resolves. User date edits still require Run report.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [autoRun, allowed, valid, branch, initialFrom, initialTo]);
 if(!allowed)return <p role="alert">{tr('يتطلب التقرير صلاحية عرض التقارير والتكلفة.','Report and costing permissions are required.')}</p>;
 return <section className="space-y-3" data-testid="recorded-raw-consumption">
  <p role="note" className="text-sm text-ui-muted">{sourceNote}</p>
  <form onSubmit={e=>{e.preventDefault();void run();}} className="flex flex-wrap items-end gap-3">
   {!evidence&&<><label>{tr('من','From')} <input type="date" value={from} onChange={e=>setFrom(e.target.value)} /></label>
   <label>{tr('إلى','To')} <input type="date" value={to} onChange={e=>setTo(e.target.value)} /></label></>}
   <button type="submit" disabled={!valid||busy} className="rounded bg-ui-primary px-3 py-2 text-ui-primary-fg disabled:opacity-40">{busy?tr('جارٍ التحميل…','Loading…'):tr('عرض التقرير','Run report')}</button>
   {canExport&&<button type="button" disabled={!result||busy||!result.report.summary.count} aria-label="Excel" onClick={()=>void run(0,true)} className="rounded border px-3 py-2 disabled:opacity-40">Excel</button>}
  </form>
  {!branch&&<p>{tr('اختر فرعًا.','Select a branch.')}</p>}
  {!!branch&&!valid&&<p role="status">{tr('اختر فترة صحيحة لا تتجاوز سنة.','Select a valid period of at most one year.')}</p>}
  {error?.key===key&&<p role="alert">{error.text}</p>}
  {result&&<>
   <dl className="flex flex-wrap gap-x-5 gap-y-2 rounded-xl border border-ui-border bg-ui-surface p-3 text-sm">
    {branchName&&<div><dt className="text-xs text-ui-muted">{tr('الفرع','Branch')}</dt><dd className="font-semibold">{branchName}</dd></div>}
    <div><dt className="text-xs text-ui-muted">{tr('الفترة الفعلية','Actual period')}</dt><dd className="font-semibold tabular-nums" dir="ltr">{result.report.from} — {result.report.to}</dd></div>
    <div><dt className="text-xs text-ui-muted">{tr('العملة','Currency')}</dt><dd className="font-semibold">{currency}</dd></div>
   </dl>
   {!result.report.history_unlimited&&<p role="status">{tr('قد تكون الفترة جزئية حسب صلاحية عرض التاريخ.','History access may make this period partial.')}</p>}
   {!!result.report.summary.zero_cost_movements&&<p role="status">{tr('حركات سُجلت بتكلفة صفر','Movements recorded at zero cost')}: {result.report.summary.zero_cost_movements}</p>}
   <div className="report-grid max-h-[65vh] overflow-auto"><table className="w-full text-sm">
    <thead className="sticky top-0 z-10 bg-ui-page-alt"><tr>{columns.map(c=><th scope="col" className="whitespace-nowrap p-2 text-start" key={c}>{c}</th>)}</tr></thead>
    <tbody>{result.report.rows.map(row=><tr key={row.raw_material_id} className="border-t border-ui-border">
     {[row.raw_material_name,row.raw_material_code,row.unit_name,formatNumber.format(row.consumed_quantity),formatNumber.format(row.returned_quantity),formatNumber.format(row.net_quantity),formatCost.format(row.consumption_value)].map((value,i)=><td key={columns[i]} className="p-2">{value}</td>)}
    </tr>)}</tbody>
    <tfoot><tr><th scope="row" colSpan={6} className="p-2 text-start">{tr('إجمالي كل الصفوف','All rows total')}</th><td className="p-2">{formatCost.format(result.report.summary.total)}</td></tr></tfoot>
   </table></div>
   {!result.report.summary.count&&<p>{tr('لا توجد حركات مسجلة لهذه الفترة.','No movements recorded for this period.')}</p>}
   <button type="button" disabled={busy||result.page===0} onClick={()=>void run(result.page-1)}>{tr('السابق','Previous')}</button>
   <span className="px-3">{result.page+1} / {Math.max(1,Math.ceil(result.report.summary.count/pageSize))}</span>
   <button type="button" disabled={busy||(result.page+1)*pageSize>=result.report.summary.count} onClick={()=>void run(result.page+1)}>{tr('التالي','Next')}</button>
  </>}
 </section>;
}
