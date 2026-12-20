import { rpc } from '@/api/rpc';
import { supabase } from '@/api';
import type { NativeStation } from './desktopPrint';
import { getActiveBranchId } from '@/lib/activeBranch';

export type Route = { name: string; width: 58 | 80 };
type Reply = { success: boolean; error?: string; state?: string; stage?:string; diagnostic?:string };
type Scope = { branchId: string; station: NativeStation; token: string; stationId?:string };
type Bridge = {
  version: number;
  printers: (scope: Scope) => Promise<Reply & { printers?: Array<{name:string;displayName?:string}> }>;
  configuredStationIds?: (scope:Scope) => Promise<Reply & { stationIds?: string[] }>;
  routes: (scope: Scope) => Promise<Reply & { routes?: Record<string,Route> | Partial<Record<string,Route>> }>;
  saveRoute: (scope: Scope & {route:Route}) => Promise<Reply>;
  resolve: (scope: Scope) => Promise<Reply & {route?:Route}>;
  onTestProgress?: (callback:(data:{ticketId:string;stage:string})=>void)=>()=>void;
  print: (scope: Scope & {ticketId:string;printerName:string;html:string;nativeProgressUi?:boolean}) => Promise<Reply>;
};
export function portableBridge(): Bridge | undefined {
  return typeof window === 'undefined' ? undefined : (window as Window & {premierPortable?:Bridge}).premierPortable;
}
export function isPortableDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  return !!portableBridge() || (/Windows/i.test(navigator.userAgent) && !window.electronAPI?.isElectron);
}
export async function portableScope(branchId:string,station:NativeStation,stationId?:string):Promise<Scope> {
  const {data,error}=await supabase.auth.getSession();
  if(error||!data.session?.access_token) throw Error('PRINT_SESSION_REQUIRED');
  return {branchId,station,token:data.session.access_token,...(stationId?{stationId}:{})};
}
type Job = { branchId:string; station:NativeStation; stationId?:string; key:string; html:string;
  saleId?:string; printNumber?:number; approvalId?:string|null; allowManualPreview?:boolean };
type PrintResult = {success:boolean; state:'accepted'|'manual_requested'|'unknown'|'failed'; error?:string; stage?:string; diagnostic?:string};

async function transition(job:Job,attemptId:string,next:string) {
  const {data,error}=await rpc<{success:boolean}>('desktop_portable_print_transition',{
    p_branch_id:job.branchId,p_station:job.station,p_key:job.key,p_attempt:attemptId,p_next:next,
  });
  if(error||!data?.success) throw Error(error?.message||'PRINT_OUTCOME_UNKNOWN');
}
/** The dialog is only made available after a confirmed pre-submission failure.
 * Its button records the manual path before opening the Windows browser dialog. */
function manualDialog(job:Job,attemptId:string,reason:string):Promise<PrintResult> {
  return new Promise(resolve=>{
    const ar=document.documentElement.dir==='rtl'||document.documentElement.lang.startsWith('ar');
    const overlay=document.createElement('div');
    overlay.setAttribute('role','dialog');
    overlay.setAttribute('aria-modal','true');
    Object.assign(overlay.style,{position:'fixed',inset:'0',zIndex:'2147483647',background:'#0008',display:'grid',placeItems:'center'});
    const box=document.createElement('div');
    Object.assign(box.style,{background:'white',color:'#222',padding:'16px',borderRadius:'12px',width:'min(420px,92vw)',display:'grid',gap:'10px'});
    const title=document.createElement('strong');
    title.textContent=ar?'طباعة يدوية':'Manual print';
    const info=document.createElement('div');
    info.textContent=(ar?'الطباعة المباشرة لم تبدأ. ':'Direct printing did not start. ')+reason;
    const frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-same-origin allow-modals');
    frame.style.cssText='width:100%;height:220px;border:1px solid #ddd';
    const print=document.createElement('button'),close=document.createElement('button');
    print.textContent=ar?'افتح نافذة الطباعة':'Open print dialog';
    close.textContent=ar?'إغلاق':'Close';
    print.disabled=true;
    frame.onload=()=>{print.disabled=false;};
    frame.srcdoc=job.html;
    box.append(title,info,frame,print,close);overlay.append(box);document.body.append(overlay);
    close.onclick=()=>{overlay.remove();resolve({success:false,state:'failed',error:'MANUAL_PRINT_CANCELLED'});};
    print.onclick=async()=>{
      if(getActiveBranchId()!==job.branchId){info.textContent=ar?'تغير الفرع النشط.':'The active branch changed.';return;}
      print.disabled=true;close.disabled=true;
      try {
        await transition(job,attemptId,'manual_started');
        const target=frame.contentWindow;
        if(!target) throw Error('PRINT_OUTCOME_UNKNOWN');
        target.focus();target.print();
        overlay.remove();resolve({success:true,state:'manual_requested'});
      } catch {
        info.textContent=ar?'راجع الطابعة والسجل قبل أي إعادة طباعة.':'Check the printer and log before retrying.';
        close.disabled=false;resolve({success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'});
      }
    };
  });
}
export async function printPortableDocument(job:Job,onStage?: (stage:string)=>void):Promise<PrintResult> {
  if(!job.branchId||getActiveBranchId()!==job.branchId||!job.key||!job.html) return {success:false,state:'failed',error:'INVALID_PRINT_REQUEST'};
  if(job.stationId && (portableBridge()?.version||0)<3)
    return {success:false,state:'failed',error:'EXACT_STATION_AGENT_REQUIRED'};
  const manual=(id:string,reason:string)=>{
    if(job.stationId||job.allowManualPreview===false)return Promise.resolve({success:false,state:'failed',error:reason} as const);
    onStage?.('manual');return manualDialog(job,id,reason);
  };
  onStage?.('reserve');
  let attemptId:string;
  try {
    const {data,error}=await rpc<{success:boolean;attemptId?:string;state?:string;error?:string}>('desktop_portable_print_reserve',{
      p_branch_id:job.branchId,p_station:job.station,p_key:job.key,p_sale_id:job.saleId||null,
      p_print_number:job.printNumber||null,p_approval_id:job.approvalId||null,
    });
    if(error||!data?.success||!data.attemptId) return {success:false,state:data?.state==='started'||data?.state==='manual_started'?'unknown':'failed',error:error?.message||data?.error||'PRINT_RESERVATION_UNCONFIRMED'};
    attemptId=data.attemptId;
  } catch { return {success:false,state:'unknown',error:'PRINT_RESERVATION_UNCONFIRMED'}; }
  const bridge=portableBridge();
  if(!bridge) return manual(attemptId,'PREMIER_PORTABLE_UNAVAILABLE');
  let scope:Scope;
  let route:Route;
  try {
    onStage?.('route');
    scope=await portableScope(job.branchId,job.station,job.stationId);
    const resolved=await bridge.resolve(scope);
    if(!resolved.success||!resolved.route) {
      const error=resolved.error||'PRINTER_NOT_CONFIGURED';
      if(/^(PRINTER_NOT_CONFIGURED|PRINTER_NOT_FOUND|PRINTER_MISMATCH)/.test(error)) return manual(attemptId,error);
      return {success:false,state:'failed',error};
    }
    route=resolved.route;
  } catch { return manual(attemptId,'PREMIER_PORTABLE_UNAVAILABLE'); }
  if(getActiveBranchId()!==job.branchId) return {success:false,state:'failed',error:'PRINT_BRANCH_CHANGED'};
  onStage?.('start');
  try { await transition(job,attemptId,'started'); }
  catch { return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'}; }
  let result:Reply;
  if(getActiveBranchId()!==job.branchId) return {success:false,state:'unknown',error:'PRINT_BRANCH_CHANGED'};
  onStage?.('send');
  let unsubscribe:(()=>void)|undefined;
  try {
    if(onStage && job.key.startsWith('test:')) unsubscribe=bridge.onTestProgress?.(event=>{
      if(event.ticketId===job.key) onStage(event.stage);
    });
    result=await bridge.print({...scope,ticketId:job.key,printerName:route.name,html:job.html,nativeProgressUi:(onStage||job.allowManualPreview===false)?false:undefined});
  } catch { return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'}; }
  finally {unsubscribe?.();}
  if(result.success && result.state==='accepted') {
    onStage?.('confirm');
    try { await transition(job,attemptId,'accepted');return {success:true,state:'accepted'}; }
    catch { return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'}; }
  }
  if(result.state==='failed' && /^(PRINTER_NOT_CONFIGURED|PRINTER_NOT_FOUND|PRINTER_MISMATCH|INVALID_PRINT_CONTENT)/.test(result.error||'')) {
    try { await transition(job,attemptId,'reserved'); }
    catch { return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'}; }
    return manual(attemptId,result.error||'PRINTER_NOT_FOUND');
  }
  return {success:false,state:'unknown',error:result.error||'PRINT_OUTCOME_UNKNOWN',stage:result.stage,diagnostic:result.diagnostic};
}

/** Render an invoice identifier without sending it to an external service. */
export async function withPortableInvoiceBarcode(html:string,invoice:string):Promise<string> {
  if(!invoice||invoice.length>40||!/^[\x20-\x7e]+$/.test(invoice)) return html;
  const {renderBarcodeSvg}=await import('@/lib/barcode');
  const svg=renderBarcodeSvg(invoice);
  const block='<div style="text-align:center;margin:2mm auto;direction:ltr">'+svg.outerHTML+'</div>';
  return /<\/body>/i.test(html)?html.replace(/<\/body>/i,block+'</body>'):html+block;
}
