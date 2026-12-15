import { rpc } from '@/api/rpc';
import { supabase } from '@/api';
import type { FixedThermalTemplate } from './localPrintAgent';

export type NativePrintReply = {
  success: boolean; state?: 'accepted' | 'failed' | 'unknown'; error?: string; duplicate?: boolean; manualEligible?: boolean;
};


export type NativeStation = 'cashier'|'kitchen'|'bar';

/** Resolve only known station codes; unknown dynamic stations fail closed. */
export function resolveNativeStationForTest(code:string):NativeStation|null {
  const value=String(code||'').trim().toLowerCase();
  if (value==='cashier'||value==='receipt') return 'cashier';
  if (/(bar|drink|beverage|barista|بار|قهوة|مشروب)/i.test(value)) return 'bar';
  if (/^(kit|kitchen|main|grill|salad|dessert|fryer)$/.test(value)||/(مطبخ|قلي|سلطة|حلويات)/i.test(value)) return 'kitchen';
  return null;
}

/** Retry startup only for transient transport/server failures. Permission and branch
 * mismatches need operator action and must remain visible without retry noise. */
export function shouldRetryDesktopQueueStart(error:string|undefined):boolean {
  return /PRINT_API_CONTEXT_HTTP_(408|425|429|5\d\d)|PRINT_CONTEXT_UNAVAILABLE|PRINT_API_CONTEXT_UNAVAILABLE/i.test(error||'');
}

/** F2 test prints use the same branch-scoped named route as station work. A unique
 * local ledger key prevents an IPC retry from creating a second test sheet. */
export async function printDesktopStationTest(input:{branchId:string;stationCode:string;printerName:string;text:string;paperWidthMm:number;testId:string}):Promise<NativePrintReply> {
  const station=resolveNativeStationForTest(input.stationCode);
  if (!station) return {success:false,state:'failed',error:'NATIVE_STATION_ROUTE_UNSUPPORTED'};
  const f2=window.electronAPI;
  if (!f2?.supportsPrintQueue) return {success:false,state:'failed',error:'NATIVE_PRINT_UPGRADE_REQUIRED'};
  const job = {branchId:input.branchId,station,printerName:input.printerName,
    text:input.text,copies:1,paperWidthMm:input.paperWidthMm};
  // Devices may still be on F2 1.1.2 when the website deploys. Keep their
  // previous authorized route; only 1.1.3 supports the local station test.
  if (!f2.printStationTest) {
    if (!f2.getPrintQueueStatus || !f2.printSilent) return {success:false,state:'failed',error:'NATIVE_PRINT_UPGRADE_REQUIRED'};
    let status;
    try { status=await f2.getPrintQueueStatus(); }
    catch { return {success:false,state:'failed',error:'PRINT_CONTEXT_NOT_AUTHORIZED'}; }
    if (!status?.active || status.branchId !== input.branchId) {
      return {success:false,state:'failed',error:status?.lastError||'PRINT_CONTEXT_NOT_AUTHORIZED'};
    }
  }
  try {
    const result = f2.printStationTest
      ? await f2.printStationTest({...job,testId:input.testId})
      : await f2.printSilent({...job,ticketId:'settings-test:'+input.testId});
    if (result?.success&&result.state==='accepted') return result;
    if (result?.state==='unknown') return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'};
    return {success:false,state:'failed',error:result?.error||'NATIVE_STATION_TEST_FAILED'};
  } catch { return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'}; }
}

export function desktopStationTestFailureMessage(error:string|undefined,ar:boolean):string {
  const code=String(error||'PRINT_FAILED').trim().toUpperCase();
  if (/PRINT_OUTCOME_UNKNOWN|UNCONFIRMED|ACK.*TIMEOUT|PRINT_SUBMITTED_RECORD_FAILED/.test(code))
    return ar?'تعذّر تأكيد نتيجة الاختبار. افحص الورقة وسجل الطباعة قبل إعادة المحاولة؛ قد تكون الورقة خرجت.':'The test result could not be confirmed. Check the paper and print log before retrying; the sheet may have printed.';
  if (/PRINT_API_CONTEXT_HTTP_401|STAFF_ACCESS_TOKEN_REQUIRED|PRINT_CONTEXT_NOT_AUTHORIZED/.test(code))
    return ar?'لم يبدأ الاختبار: جلسة Premier غير متاحة أو انتهت. سجّل الدخول بحساب الفرع ثم أعد المحاولة.':'Test did not start: the Premier session is missing or expired. Sign in with the branch account, then retry.';
  if (/PRINT_API_CONTEXT_HTTP_403|DEVICE_BRANCH_NOT_CONFIGURED_OR_MISMATCH|LOCAL_BRANCH_REQUIRED/.test(code))
    return ar?'لم يبدأ الاختبار: الفرع أو حساب الموظف أو الجهاز غير مصرح به. طابق فرع F2 مع الفرع المحدد وتحقق من صلاحية الطباعة.':'Test did not start: the branch, staff account, or device is not authorized. Match the F2 branch and check print permission.';
  if (/NATIVE_STATION_ROUTE_UNSUPPORTED/.test(code))
    return ar?'لم يبدأ الاختبار: لا يوجد مسار F2 معروف لهذه المحطة. راجع ربط المحطة بالطابعة.':'Test did not start: F2 has no route for this station. Check the station-to-printer mapping.';
  if (/NATIVE_PRINT_UPGRADE_REQUIRED|PRINT_BRIDGE_UNAVAILABLE/.test(code))
    return ar?'لم يبدأ الاختبار: نسخة F2 الحالية لا تدعم الطباعة من الموقع. حدّث Premier Desktop F2.':'Test did not start: this F2 version does not support printing from the website. Update Premier Desktop F2.';
  if (/PRINTER_NOT_FOUND|PRINTER_MISMATCH|PRINTER_NOT_CONFIGURED|WINDOWS_PRINTER/.test(code))
    return ar?'لم تبدأ الطباعة: الطابعة المحددة غير موجودة في Windows أو اسمها لا يطابق إعداد الفرع.':'Printing did not start: the selected printer is missing in Windows or its name does not match the branch setting.';
  if (/INVALID_PRINTER_SETTINGS|PRINT_CALLBACK_TIMEOUT|PRINT_LOAD_TIMEOUT|NO_CONTENT_TO_PRINT/.test(code))
    return ar?'وصل الاختبار إلى F2 لكن الطباعة تعثرت في إعدادات برنامج تشغيل الطابعة أو تجهيز محتوى الاختبار. راجع تعريف الطابعة ثم جرّب مرة واحدة.':'F2 received the test, but the printer driver or test content could not be prepared. Check the driver, then retry once.';
  if (/PRINT_API_CONTEXT_HTTP_(408|425|429|5\d\d)|PRINT_CONTEXT_UNAVAILABLE|PRINT_API_CONTEXT_UNAVAILABLE/.test(code))
    return ar?'لم يبدأ الاختبار: خدمة الطباعة لم ترد أو الاتصال انقطع. انتظر حتى يعود اتصال F2 ثم افحص السجل قبل إعادة المحاولة.':'Test did not start: the print service did not respond or the connection was interrupted. Wait for F2 to reconnect and check the log before retrying.';
  return ar?'تعذّر إرسال اختبار الطباعة لسبب غير مصنف. افتح سجل الطباعة وانسخ تشخيص المحاولة ووقتها للدعم.':'The test could not be submitted for an unclassified reason. Open the print log and share its diagnostic and attempt time with support.';
}

export function supportsDesktopQueue(): boolean {
  return typeof window !== 'undefined' && window.electronAPI?.supportsPrintQueue === true;
}

export function desktopPrintEvent(): void {
  window.dispatchEvent(new Event('premier:desktop-print-enrolled'));
}

/** Current F2 needs exact branch/station; native controller resolves its
 * server-approved Windows name. Never fall back after a native attempt. */
export async function printDesktopReceipt(input: {
  branchId: string; ticketId: string; html: string; paperWidthMm: number;
}): Promise<NativePrintReply> {
  const f2 = window.electronAPI;
  if (!f2?.supportsPrintQueue || !f2.getPrintQueueStatus) return {success:false,error:'NATIVE_PRINT_UPGRADE_REQUIRED'};
  let status;
  try { status = await f2.getPrintQueueStatus(); }
  catch { return {success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'}; }
  if (!status?.active || status.branchId !== input.branchId) {
    return {success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'};
  }
  try {
    const result = await f2.printSilent({...input,station:'cashier',copies:1});
    if (result?.success && result.state === 'accepted') return result;
    if (result?.state === 'unknown') return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'};
    return {success:false,state:'failed',error:result?.error || 'NATIVE_RECEIPT_PRINT_FAILED'};
  } catch {
    // Submission could have occurred before IPC disconnected.
    return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'};
  }
}

export async function snapshotTicketId(orderId: string, payload: object): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload)));
  const hash = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  return 'open:'+orderId+':'+hash;
}

export function receiptPrintFailureMessage(error: string | undefined, ar: boolean): string {
  const reason = error || 'PRINT_FAILED';
  if (/^PRINT_API_CONTEXT_HTTP_(401|403)$|^PRINT_CONTEXT_(NOT_AUTHORIZED|CHANGED)$|^DEVICE_BRANCH_NOT_CONFIGURED/.test(reason)) {
    return ar ? 'الطباعة لم تبدأ. سجّل جهاز ويندوز لهذا الفرع وطابق معرّف الفرع في F2.'
      : 'Print did not start. Enroll this Windows device for the branch and match the F2 branch ID.';
  }
  if (/PRINTER_(NOT_FOUND|MISMATCH|NOT_CONFIGURED)|CASHIER_PRINTER_NOT_CONFIGURED/.test(reason)) {
    return ar ? 'الطباعة لم تبدأ. راجع اسم طابعة الكاشير المحدد في إعدادات الفرع.'
      : 'Print did not start. Check the exact cashier printer name in branch settings.';
  }
  if (reason === 'MANUAL_PRINT_RESUME_FROM_HISTORY') {
    return ar ? 'نافذة الطباعة اتقفلت قبل بدء الطباعة. افتح نفس العملية من سجل الطباعة.'
      : 'The window closed before printing started. Resume this attempt from the print log.';
  }
  if (/UNCONFIRMED|OUTCOME_UNKNOWN|RECORD_FAILED/.test(reason)) {
    return ar ? 'قد تكون الورقة خرجت. راجع الطابعة قبل أي إعادة طباعة.'
      : 'The receipt may have printed. Check the printer before any reprint.';
  }
  return (ar ? 'تعذّرت طباعة الإيصال: ' : 'Receipt printing failed: ')+reason;
}

export async function printAuthorizedDesktopReceipt(input: {
  branchId:string; saleId:string; printNumber:number; approvalRequestId:string|null; html:string; paperWidthMm:number;
}): Promise<NativePrintReply> {
  let status;
  try { status = await window.electronAPI?.getPrintQueueStatus?.(); }
  catch { return {success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'}; }
  if (!status?.active || status.branchId!==input.branchId) {
    const state = getDesktopConnectionState();
    // Fallback is eligible only before authorizing or invoking native printing.
    // Do not convert permission, wrong branch, a missing bridge, or a busy startup
    // into permission to print via an alternate route.
    const sameBranch = !state.branchId || state.branchId === input.branchId;
    const offline = state.kind === 'off' || (state.kind === 'error' && shouldRetryDesktopQueueStart(state.error));
    const reason = status?.lastError;
    if (status?.active === false && (!status.branchId || status.branchId === input.branchId)
        && sameBranch && offline && (!reason || shouldRetryDesktopQueueStart(reason))) {
      return {success:false,error:'PRINT_CONTEXT_UNAVAILABLE',manualEligible:true};
    }
    return {success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'};
  }
  const args = {
    p_branch_id:input.branchId, p_device_id:status.deviceId, p_sale_id:input.saleId,
    p_print_number:input.printNumber,p_approval_request_id:input.approvalRequestId,
  };
  try {
    const start = await rpc<{success?:boolean;recorded?:boolean}>('desktop_print_authorize_receipt',{...args,p_record:false});
    if (start.error?.message === 'DESKTOP_MANUAL_RECEIPT_RESERVED') {
      return {success:false,error:'DESKTOP_MANUAL_RECEIPT_RESERVED',manualEligible:true};
    }
    if (start.error || !start.data?.success) return {success:false,error:start.error?.message||'PRINT_NOT_AUTHORIZED'};
    if (start.data.recorded) return {success:true,state:'accepted',duplicate:true};
  } catch { return {success:false,error:'PRINT_AUTHORIZATION_UNAVAILABLE'}; }
  const sent=await printDesktopReceipt({
    branchId:input.branchId,ticketId:'receipt:'+input.saleId+':'+input.printNumber,html:input.html,paperWidthMm:input.paperWidthMm,
  });
  if (!sent.success) return sent;
  try {
    const done=await rpc<{success?:boolean;recorded?:boolean}>('desktop_print_authorize_receipt',{...args,p_record:true});
    if (!done.data?.success || !done.data.recorded || done.error) throw Error();
    return sent;
  } catch { return {success:false,state:'unknown',error:'PRINT_SUBMITTED_RECORD_FAILED'}; }
}

export type ManualPrintHandoff = {
  success: boolean;
  error?: string;
  traceId?: string;
  ticketId?: string;
  station?: string;
  printerName?: string;
  paperWidthMm?: 58|80;
  payload?: { text?: string; html?: string; template?: FixedThermalTemplate };
};

/** Reserve and start the same manual receipt transaction using the staff's
 * existing session. This path still works when the Pages proxy is down. */
export async function reserveDirectManualReceipt(input: {
  branchId:string; saleId:string; printNumber:number; approvalRequestId:string|null; template:FixedThermalTemplate; text:string;
}): Promise<ManualPrintHandoff> {
  try {
    const {data,error}=await rpc<ManualPrintHandoff>('desktop_print_reserve_manual_receipt',{
      p_branch_id:input.branchId,p_sale_id:input.saleId,p_print_number:input.printNumber,
      p_approval_request_id:input.approvalRequestId,p_template:input.template,p_text:input.text,
    });
    return error || !data?.success ? {success:false,error:error?.message || 'MANUAL_PRINT_RESERVE_UNCONFIRMED'} : data;
  } catch { return {success:false,error:'MANUAL_PRINT_RESERVE_UNCONFIRMED'}; }
}

export async function startDirectManualReceipt(branchId:string,ticketId:string):Promise<NativePrintReply> {
  try {
    const {data,error}=await rpc<NativePrintReply>('desktop_print_manual_started',{
      p_branch_id:branchId,p_ticket_id:ticketId,
    });
    return error || !data?.success
      ? {success:false,state:'unknown',error:'MANUAL_PRINT_START_UNCONFIRMED'} : {success:true};
  } catch { return {success:false,state:'unknown',error:'MANUAL_PRINT_START_UNCONFIRMED'}; }
}

/** Atomically removes a not-yet-claimed kitchen ticket from F2 before opening a manual print view. */
export async function handoffDesktopPrintJob(branchId:string,ticketId:string):Promise<ManualPrintHandoff> {
  if (typeof window==='undefined') return {success:false,error:'MANUAL_PRINT_UNAVAILABLE'};
  try {
    const {data,error}=await supabase.auth.getSession();
    const token=data.session?.access_token;
    if(error||!token) return {success:false,error:'PRINT_SESSION_REQUIRED'};
    const response=await fetch('/api/desktop-print/manual',{
      method:'POST',cache:'no-store',
      headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
      body:JSON.stringify({branchId,ticketId}),
    });
    const result=await response.json().catch(()=>null) as ManualPrintHandoff|null;
    const traceId=response.headers.get('X-Print-Trace-Id')||result?.traceId;
    if(!response.ok||!result?.success) return {
      success:false,error:result?.error||'MANUAL_PRINT_UNAVAILABLE',traceId,
    };
    return {...result,traceId};
  } catch {
    // The handoff may have committed before the response was lost. Never retry or open a second copy automatically.
    return {success:false,error:'MANUAL_HANDOFF_RESULT_UNKNOWN'};
  }
}

/** Records that the manual print dialog is about to launch. Once this commits,
 * retries require a physical printer check and cannot reopen automatically. */
export async function markDesktopPrintManualStarted(branchId:string,ticketId:string):Promise<{success:boolean;error?:string;traceId?:string}> {
  if (typeof window==='undefined') return {success:false,error:'MANUAL_PRINT_UNAVAILABLE'};
  try {
    const {data,error}=await supabase.auth.getSession();
    const token=data.session?.access_token;
    if(error||!token) return {success:false,error:'PRINT_SESSION_REQUIRED'};
    const response=await fetch('/api/desktop-print/manual-start',{
      method:'POST',cache:'no-store',
      headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
      body:JSON.stringify({branchId,ticketId}),
    });
    const result=await response.json().catch(()=>null) as {success?:boolean;error?:string;traceId?:string}|null;
    const traceId=response.headers.get('X-Print-Trace-Id')||result?.traceId;
    if(!response.ok||!result?.success) return {success:false,error:result?.error||'MANUAL_PRINT_START_UNCONFIRMED',traceId};
    return {success:true,traceId};
  } catch {
    return {success:false,error:'MANUAL_PRINT_START_UNCONFIRMED'};
  }
}

export type DesktopConnectionState = { kind:'off'|'starting'|'ready'|'error'; branchId?:string; error?:string };
let connection:DesktopConnectionState={kind:'off'};
const subscribers=new Set<()=>void>();
export function setDesktopConnectionState(next:DesktopConnectionState):void {
  connection=next;
  subscribers.forEach(notify=>notify());
}
export const getDesktopConnectionState=()=>connection;
export function subscribeDesktopConnection(notify:()=>void):()=>void {
  subscribers.add(notify);
  return ()=>{subscribers.delete(notify);};
}
export function desktopConnectionLabel(status:DesktopConnectionState, ar:boolean):string {
  if(status.kind==='ready') return ar?'الجهاز مصرح له بالطباعة':'Device is authorized to print';
  if(status.kind==='starting') return ar?'جارٍ التحقق من الجهاز':'Checking this device';
  const error=status.error||'';
  if(error.includes('DEVICE_BRANCH_NOT_CONFIGURED_OR_MISMATCH') || error==='LOCAL_BRANCH_REQUIRED')
    return ar?'أدخل نفس معرّف الفرع في إعدادات F2 ثم احفظ.':'Enter the same branch ID in F2 settings and save.';
  if(/CONTEXT_HTTP_403|PRINT_CONTEXT_NOT_AUTHORIZED/.test(error))
    return ar?'الحساب أو الجهاز غير مسجل لمحطات هذا الفرع. راجع التسجيل والصلاحيات.':'This account/device is not enrolled for this branch. Check enrollment and permissions.';
  if(/CONTEXT_HTTP_401|STAFF_ACCESS_TOKEN_REQUIRED/.test(error))
    return ar?'جلسة بريمير غير متاحة. سجّل دخولك بحساب الفرع.':'A Premier staff session is required. Sign in to Premier.';
  return status.kind==='error'
    ? (ar?'تعذر اتصال خدمة الطباعة: ':'Could not connect the print service: ')+error
    : (ar?'الطباعة المباشرة غير متصلة':'Direct printing is not connected');
}
