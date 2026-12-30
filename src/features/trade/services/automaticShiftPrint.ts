import type { Language } from '@/lib/types';
import { fetchShiftClosingReportServer } from './shiftClosingFinancials';
import { requestThermalShiftReportPrint, type ReportPrintScope } from './shiftReportPrint';

export async function enqueueAutomaticShiftZReport(params: {
  shiftId: string;
  branchId: string;
  currency: string;
  lang: Language;
  scope: ReportPrintScope;
}): Promise<{ accepted: boolean; preview?: boolean; jobId?: string; stationCode?: string; error?: string }> {
  try {
    if (!params.scope.current()) return {accepted:false,error:'PRINT_BRANCH_CHANGED'};
    const summary = await fetchShiftClosingReportServer(params.shiftId);
    if (summary.shiftId!==params.shiftId || summary.branchId!==params.branchId || !summary.closedAt || !params.scope.current())
      return {accepted:false,error:'SHIFT_REPORT_SCOPE_MISMATCH'};
    return await requestThermalShiftReportPrint({summary,currency:params.currency,lang:params.lang,scope:params.scope,automatic:true});
  } catch (error) {
    return {
      accepted: false,
      error: error instanceof Error ? error.message : 'Z_REPORT_QUEUE_FAILED',
    };
  }
}
