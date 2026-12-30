import { supabase } from '@/api';
import { getActiveBranchId, subscribeActiveBranchId } from '@/lib/activeBranch';
import type { Language } from '@/lib/types';
import { enqueueCloudReportPrint } from '@/features/pos/services/cloudPrint';
import { isCloudPrintConfiguredForBranch } from '@/features/pos/services/printMode';
import { portableBridge, printPortableDocument } from '@/features/pos/services/portablePrint';
import { buildThermalZReportHtml, buildThermalZReportText, type ShiftClosingSummary } from './shiftClosingReport';

export type ReportPrintScope = {
  actorId: string;
  current: () => boolean;
};
type ReportPrintResult = { accepted: boolean; preview?: boolean; error?: string; jobId?: string; stationCode?: string };
let dismissPreview: (() => void) | undefined;
let previewCurrent: (() => boolean) | undefined;

/** Retire a preview owned by a workspace whose verified scope has changed. */
export function dismissInvalidInlineShiftReportPreview(): void {
  if (previewCurrent && !previewCurrent()) dismissPreview?.();
}
const inFlight = new Set<string>();
const uncertain = new Set<string>();
const autoAccepted = new Set<string>();
const autoPreviewed = new Set<string>();

// The trusted app report builders used below embed an onload print. Strip it
// for both the native renderer and the explicit in-app browser print path.
export function withoutAutomaticReportPrint(html: string): string {
  return html.replace(/(<body\b[^>]*?)\s+onload\s*=\s*["']window\.print\(\);?["']/i, '$1');
}

/** Existing report HTML stays inside a scriptless, same-origin print iframe.
 * A second explicit click invokes print, even when asynchronous report reads
 * have lost their original browser user activation. No new window is opened. */
export function openInlineShiftReportPreview(html: string, lang: Language, scope: ReportPrintScope): boolean {
  if (!scope.actorId || !scope.current() || typeof document === 'undefined') return false;
  dismissPreview?.();
  const ar = lang === 'ar';
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', ar ? 'معاينة تقرير الإغلاق' : 'Closing report preview');
  overlay.setAttribute('data-shift-print-preview', '');
  overlay.dir = ar ? 'rtl' : 'ltr';
  Object.assign(overlay.style, {position:'fixed',inset:'0',zIndex:'2147483646',background:'#0009',display:'grid',placeItems:'center',padding:'12px'});
  const box = document.createElement('div');
  Object.assign(box.style, {background:'white',color:'#222',width:'min(900px,100%)',height:'min(90vh,780px)',display:'flex',flexDirection:'column',padding:'12px',gap:'10px',borderRadius:'12px'});
  const frame = document.createElement('iframe');
  frame.title = ar ? 'معاينة تقرير الإغلاق' : 'Closing report preview';
  frame.setAttribute('sandbox','allow-same-origin allow-modals');
  frame.style.cssText='flex:1;width:100%;min-height:0;border:1px solid #ddd;background:white';
  const actions = document.createElement('div');
  actions.style.cssText='display:flex;gap:8px;align-items:center;justify-content:flex-end';
  const print = document.createElement('button'), close = document.createElement('button');
  print.textContent=ar?'طباعة':'Print'; close.textContent=ar?'إغلاق':'Close';
  print.style.cssText='background:#1456ad;color:white;padding:8px 20px;border-radius:6px';
  close.style.cssText='padding:8px 20px;border:1px solid #aaa;border-radius:6px';
  print.disabled=true;
  let disposed=false;
  const cleanup:{branch?:()=>void;auth?:()=>void}={};
  const dismiss=()=>{
    if(disposed)return;disposed=true;
    window.removeEventListener('keydown',onKey);
    cleanup.branch?.();cleanup.auth?.();overlay.remove();
    if(dismissPreview===dismiss){dismissPreview=undefined;previewCurrent=undefined;}
  };
  const onKey=(ev:KeyboardEvent)=>{if(ev.key==='Escape')dismiss()};
  dismissPreview=dismiss;
  previewCurrent=scope.current;
  print.onclick=()=>{
    if (!scope.current() || disposed) { dismiss(); return; }
    if (print.disabled) return;
    const target=frame.contentWindow;
    if(!target)return;
    print.disabled=true;
    try { target.focus(); target.print(); } catch { print.textContent=ar?'تعذر طلب الطباعة؛ أغلق المعاينة وأعد المحاولة':'Cannot request printing; close preview and try again'; }
  };
  close.onclick=dismiss;
  frame.onload=()=>{if(scope.current()&&!disposed)print.disabled=false;else dismiss();};
  actions.append(close,print);box.append(frame,actions);overlay.append(box);
  frame.srcdoc=withoutAutomaticReportPrint(html);
  document.body.append(overlay);
  window.addEventListener('keydown',onKey);
  cleanup.branch=subscribeActiveBranchId(()=>{if(!scope.current())dismiss();});
  const existingActor=scope.actorId;
  const authSub=supabase.auth.onAuthStateChange((_event,session)=>{
    if(session?.user?.id!==existingActor)dismiss();
  }).data.subscription;
  cleanup.auth=()=>authSub.unsubscribe();
  if(disposed)cleanup.auth();
  close.focus();
  return true;
}

export async function requestThermalShiftReportPrint(params:{
  summary:ShiftClosingSummary; currency:string; lang:Language; scope:ReportPrintScope;
  automatic?:boolean; cloud?:boolean;
}):Promise<ReportPrintResult>{
  const {summary,currency,lang,scope,automatic=false,cloud=true}=params;
  if(!summary.shiftId||!summary.branchId||!scope.actorId||!scope.current())
    return {accepted:false,error:'PRINT_BRANCH_CHANGED'};
  const base=`${scope.actorId}:${summary.branchId}:${summary.shiftId}`;
  const intent=`${automatic?'auto':'manual'}:${base}`;
  if(automatic&&autoAccepted.has(base))return {accepted:true};
  if(automatic&&autoPreviewed.has(base))return {accepted:true,preview:true};
  if(inFlight.has(intent))return {accepted:false,error:'PRINT_IN_PROGRESS'};
  if(uncertain.has(intent))return {accepted:false,error:'PRINT_OUTCOME_UNKNOWN'};
  inFlight.add(intent);
  try {
    const html=withoutAutomaticReportPrint(buildThermalZReportHtml(summary,currency,lang));
    const cloudEnabled=cloud&&isCloudPrintConfiguredForBranch(summary.branchId);
    // Automatic close retains the original cloud deduplication path if enabled;
    // an explicit F2 click uses its exact local cashier mapping immediately.
    if(portableBridge()&&(!automatic||!cloudEnabled)){
      if(getActiveBranchId()!==summary.branchId||!scope.current())return {accepted:false,error:'PRINT_BRANCH_CHANGED'};
      const key=automatic?`zreport:auto:${summary.shiftId}`:`zreport:${summary.shiftId}:${crypto.randomUUID()}`;
      const result=await printPortableDocument({branchId:summary.branchId,station:'cashier',key,html,allowManualPreview:false});
      if(result.state==='unknown')uncertain.add(intent);
      if(result.state==='accepted'&&result.success){if(automatic)autoAccepted.add(base);return {accepted:true};}
      return {accepted:false,error:result.error||'PRINT_OUTCOME_UNKNOWN'};
    }
    if(cloudEnabled){
      if(!scope.current())return {accepted:false,error:'PRINT_BRANCH_CHANGED'};
      const key=automatic?`zreport:auto:${summary.shiftId}`:`zreport:${summary.shiftId}:${crypto.randomUUID()}`;
      const result=await enqueueCloudReportPrint({branchId:summary.branchId,
        payload:{text:buildThermalZReportText(summary,currency,lang),paperWidthMm:80,copies:1},idempotencyKey:key});
      if(!result.accepted&&result.error!=='OFFLINE')uncertain.add(intent);
      if(result.accepted&&automatic)autoAccepted.add(base);
      return result;
    }
    const opened=openInlineShiftReportPreview(html,lang,scope);
    if(opened&&automatic)autoPreviewed.add(base);
    return opened?{accepted:true,preview:true}:{accepted:false,error:'PRINT_BRANCH_CHANGED'};
  }catch{
    uncertain.add(intent);
    return {accepted:false,error:'PRINT_OUTCOME_UNKNOWN'};
  }finally{inFlight.delete(intent);}
}
