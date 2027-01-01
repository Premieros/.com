import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useMovementActors } from '@/hooks/useMovementActors';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Timer, Play, Square, Printer, FileText, CalendarCheck, AlertTriangle } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useSettings } from '@/context/SettingsContext';
import { describeAutoCloseReview } from '@/lib/autoCloseReview';
import { useBranches } from '@/hooks/useBranches';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPanel, DesignPagination } from '@/components/design';
import { DataTable, type Column } from '@/components/DataTable';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import { Button } from '@/components/Button';
import { Input, Textarea } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { BranchBadge } from '@/components/BranchBadge';
import { formatCurrency, formatDateTime } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import type { Shift, RpcResult } from '@/lib/types';
import { buildA4ZReportHtml } from '../services/shiftClosingReport';
import { fetchShiftClosingReportServer } from '../services/shiftClosingFinancials';
import { buildA4DayClosingReportHtml, fetchDayClosingReportServer } from '../services/dayClosingReport';
import { fetchDayTreasuryFunding } from '../services/dayTreasuryFunding';
import { getActiveBranchId } from '@/lib/activeBranch';
import { dismissInvalidInlineShiftReportPreview, openInlineShiftReportPreview, requestThermalShiftReportPrint, type ReportPrintScope } from '../services/shiftReportPrint';
import { enqueueAutomaticShiftZReport } from '../services/automaticShiftPrint';

interface ShiftUserRow { id: string; full_name: string | null; email: string | null; }
interface ActiveShiftPayload { open?: boolean; shift?: { id?: string; expected?: number }; }
function recordedAmount(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}
function verifiedExpected(data: unknown, shiftId: string): number | null {
  const active = data as ActiveShiftPayload | null;
  return active?.open === true && active.shift?.id === shiftId ? recordedAmount(active.shift.expected) : null;
}
interface ShiftCloseResult extends RpcResult {
  open_order_count?: number;
  open_table_count?: number;
  open_orders_preserved?: boolean;
  next_shift_id?: string | null;
  next_shift_opening_amount?: number | null;
}
interface BusinessDayCloseResult extends RpcResult {
  daily_close_id?: string;
  already_closed?: boolean;
  rolled_over?: boolean;
  closed_business_date?: string;
  next_business_date?: string;
  shift_preserved?: boolean;
}
interface CloseBlock { openOrderCount: number; openTableCount: number; }

function businessDateForShift(openedAt: string, businessDayStart = '00:00'): string {
  const date = new Date(openedAt);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const localDate = `${part('year')}-${part('month')}-${part('day')}`;
  const openMinutes = Number(part('hour') || 0) * 60 + Number(part('minute') || 0);
  const [startHour = 0, startMinute = 0] = businessDayStart.split(':').map(Number);
  const cutoffMinutes = startHour * 60 + startMinute;
  if (openMinutes >= cutoffMinutes) return localDate;

  const previous = new Date(`${localDate}T12:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

export function ShiftsPage() {
  const { t, lang } = useLanguage();
  const { show } = useToast();
  const { user,session,loading:authLoading } = useAuth();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const can = useCan();
  const history = useHistoryAccess();
  const isAr = lang === 'ar';

  const { rows: items, loading, error, total, hasMore, loadMore, loadingMore, refresh: reloadShifts } = usePaginatedRows<Shift>({
    table: 'shifts',
    select: 'id, branch_id, cashier_id, opened_at, closed_at, opening_amount, expected_amount, actual_amount, difference, status, notes, created_at',
    order: { column: 'opened_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    or: history.minIso ? `opened_at.gte.${history.minIso},status.eq.open` : undefined,
    pageSize: 100,
  });
  const [search, setSearch] = useState('');
  const { branches } = useBranches();
  const { effectiveSettings, branchSettingsMap, autoCloseReviews } = useSettings();
  const currency = effectiveSettings(branchFilter)?.currency || 'EGP';
  const targetBranchId = branchFilter || user?.branch_id || '';
  const targetBusinessDaySettings = targetBranchId ? branchSettingsMap[targetBranchId] : null;
  const closesShiftWithDay = targetBusinessDaySettings?.business_day_mode === 'fixed_time' && targetBusinessDaySettings?.auto_close_shift_at_day_end === true;
  const [users, setUsers] = useState<ShiftUserRow[]>([]);
  const [liveExpectedState, setLiveExpectedState] = useState<{ rows: Shift[]; generation: number; values: Record<string, number | null> } | null>(null);

  const [openModal, setOpenModal] = useState(false);
  const [openForm, setOpenForm] = useState({ opening_amount: 0, notes: '' });
  const [closeTarget, setCloseTarget] = useState<Shift | null>(null);
  const [closeForm, setCloseForm] = useState({ actual_amount: '', notes: '' });
  const [closeExpected, setCloseExpected] = useState<number | null>(null);
  const closeScopeRef = useRef<ReportPrintScope | null>(null);
  const closeRequestRef = useRef(0);
  const closeSubmitRef = useRef(false);
  const closeAllowed = can('shifts.close');
  const closeAllowedRef = useRef(closeAllowed);
  closeAllowedRef.current = closeAllowed;
  const [closeBlock, setCloseBlock] = useState<CloseBlock | null>(null);
  const [closing, setClosing] = useState(false);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const printingRef = useRef(false);
  const actorId=!authLoading&&user?.is_active===true&&session?.user.id===user.id&&session.access_token?user.id:'';
  const reportMounted = useRef(true);
  const reportAllowed = can('shifts.view') && !branchScope.loading;
  const fundingAllowed = can('accounts.view') && (user?.role === 'super_admin' || can('shifts.day_close') || can('shifts.report.shift'));
  const reportKey = JSON.stringify([actorId, reportAllowed, fundingAllowed, history.minIso ?? null, [...branchScope.selectedBranchIds].sort(), getActiveBranchId()]);
  const reportContext = useRef({ key: reportKey, generation: 0, actorId, allowed: reportAllowed, branches: branchScope.selectedBranchIds });
  reportContext.current = {
    key: reportKey, generation: reportContext.current.generation + (reportContext.current.key === reportKey ? 0 : 1),
    actorId, allowed: reportAllowed, branches: branchScope.selectedBranchIds,
  };
  useEffect(() => {
    reportMounted.current=true;
    return () => {
      reportMounted.current=false;
      reportContext.current.generation++;
      dismissInvalidInlineShiftReportPreview();
    };
  },[]);
  useEffect(() => { dismissInvalidInlineShiftReportPreview(); });
  const scopeForReport = (branchId: string): ReportPrintScope => {
    const active = getActiveBranchId(), generation=reportContext.current.generation;
    return {actorId,current:()=>Boolean(reportMounted.current && actorId && branchId && reportContext.current.actorId===actorId &&
      reportContext.current.generation===generation && reportContext.current.allowed &&
      reportContext.current.branches.includes(branchId) && getActiveBranchId()===active)};
  };
  const [dayCloseModal, setDayCloseModal] = useState(false);
  const [dayClosing, setDayClosing] = useState(false);
  const [dayDate, setDayDate] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }));

  async function loadMeta() {
    const { data } = await supabase.from('users').select('id, full_name, email');
    setUsers((data as ShiftUserRow[]) || []);
  }
  useEffect(() => { void loadMeta(); }, []);

  useEffect(() => {
    let cancelled = false;
    const generation = reportContext.current.generation;
    const openItems = items.filter(shift => shift.status === 'open' && reportContext.current.branches.includes(shift.branch_id));
    if (actorId && reportAllowed && openItems.length > 0) {
      void Promise.all(openItems.map(async shift => {
        try {
          const { data, error } = await api.pos.getActiveShift({ p_branch_id: shift.branch_id });
          return [shift.id, error ? null : verifiedExpected(data, shift.id)] as const;
        } catch { return [shift.id, null] as const; }
      })).then(entries => {
        if (!cancelled && reportContext.current.generation === generation) {
          setLiveExpectedState({ rows: items, generation, values: Object.fromEntries(entries) });
        }
      });
    }
    return () => { cancelled = true; };
  }, [items, actorId, reportAllowed, reportKey]);

  const getExpectedAmount = (shift: Shift): number | null => {
    if (shift.status !== 'open') return recordedAmount(shift.expected_amount);
    return liveExpectedState?.rows === items && liveExpectedState.generation === reportContext.current.generation
      ? liveExpectedState.values[shift.id] ?? null : null;
  };
  const unavailable = isAr ? 'غير متاح' : 'Unavailable';
  const drawerValue = (value: number | null) => value === null ? unavailable : formatCurrency(value, currency, lang);
  const actualCloseAmount = recordedAmount(closeForm.actual_amount);
  const closeCurrent = Boolean(closeTarget && closeAllowed && closeScopeRef.current?.current());
  const dismissClose = useCallback(() => { ++closeRequestRef.current; closeScopeRef.current = null; setCloseTarget(null); setCloseExpected(null); setCloseBlock(null); }, []);
  useEffect(() => {
    if (closeTarget && !closeCurrent) dismissClose();
  }, [closeTarget, closeCurrent, dismissClose]);

  const joinedItems = useMemo(() => {
    const cashierById = new Map(users.map((u) => [u.id, u]));
    return items.map((s) => ({
      ...s,
      branch: branches.find((b) => b.id === s.branch_id),
      cashier: cashierById.get(s.cashier_id) as unknown as Shift['cashier'],
    }));
  }, [items, users, branches]);

  const openShift = async () => {
    if (!can('shifts.open')) return;
    if (!targetBranchId) { show(t('selectBranchFirst'), 'error'); return; }
    const existingOpen = items.find((shift) => shift.branch_id === targetBranchId && shift.status === 'open');
    if (existingOpen) {
      show(isAr ? 'يوجد شفت مفتوح بالفعل لهذا الفرع. يجب إغلاقه قبل فتح شفت جديد.' : 'This branch already has an open shift. Close it before opening another.', 'error');
      setOpenModal(false);
      return;
    }
    const { data, error: openError } = await api.shifts.open({
      p_branch_id: targetBranchId,
      p_opening_amount: 0,
      p_notes: openForm.notes || null,
    });
    if (openError) { show(openError.message, 'error'); return; }
    const res = data as RpcResult | null;
    if (!res?.success) {
      show(res?.detail || res?.error || t('error'), 'error');
      if (res?.error === 'SHIFT_ALREADY_OPEN') { setOpenModal(false); reloadShifts(); }
      return;
    }
    await logAudit('create', 'shifts', res.shift_id || '', { opening_amount: 0 });
    show(t('shiftOpened'), 'success');
    setOpenModal(false);
    setOpenForm({ opening_amount: 0, notes: '' });
    reloadShifts();
  };

  const openCloseModal = async (shift: Shift) => {
    if (!closeAllowed || closing || shift.status !== 'open' || !shift.branch_id) return;
    const scope = scopeForReport(shift.branch_id);
    if (!scope.current()) return;
    const request = ++closeRequestRef.current;
    let expected: number | null = null;
    try {
      const { data, error } = await api.pos.getActiveShift({ p_branch_id: shift.branch_id });
      if (!error) expected = verifiedExpected(data, shift.id);
    } catch { /* an unverified read is never a counted balance */ }
    if (request !== closeRequestRef.current || !scope.current() || !closeAllowedRef.current) return;
    setLiveExpectedState(current => ({ rows: items, generation: reportContext.current.generation,
      values: { ...(current?.rows === items && current.generation === reportContext.current.generation ? current.values : {}), [shift.id]: expected } }));
    if (expected === null) {
      show(isAr ? 'تعذر التحقق من الوردية الحالية. حدّث البيانات ثم أعد محاولة الإغلاق.' : 'Could not verify the current shift. Refresh and try closing again.', 'error');
      return;
    }
    closeScopeRef.current = scope;
    setCloseTarget(shift);
    setCloseExpected(expected);
    setCloseBlock(null);
    setCloseForm({ actual_amount: '', notes: '' });
  };

  const finishClose = async (res: ShiftCloseResult, preservedOpenOrders: boolean, autoReportScope: ReportPrintScope) => {
    if (!closeTarget) return;
    await logAudit('update', 'shifts', closeTarget.id, {
      expected: res.expected,
      actual: res.actual,
      difference: res.difference,
      open_orders_preserved: preservedOpenOrders,
      open_order_count: res.open_order_count ?? 0,
      open_table_count: res.open_table_count ?? 0,
      next_shift_id: res.next_shift_id ?? null,
      next_shift_opening_amount: res.next_shift_opening_amount ?? null,
    });

    const zQueued = await enqueueAutomaticShiftZReport({
      shiftId: closeTarget.id,
      branchId: closeTarget.branch_id,
      currency: effectiveSettings(closeTarget.branch_id)?.currency || currency,
      lang,
      scope: autoReportScope,
    });
    if (!zQueued.accepted) {
      show(
        isAr
          ? `تم إغلاق الوردية ولكن تعذر إنشاء أمر طباعة Z-Report: ${zQueued.error || 'PRINT_QUEUE_FAILED'}`
          : `Shift closed, but Z-Report print job could not be queued: ${zQueued.error || 'PRINT_QUEUE_FAILED'}`,
        'error',
      );
    }

    show(
      preservedOpenOrders
        ? (res.next_shift_id
          ? (isAr ? 'تم إغلاق الوردية وفتح وردية جديدة برصيد 0 تلقائيًا؛ الطلبات والطاولات المفتوحة مستمرة كما هي' : 'Shift closed and a new zero-opening shift started automatically; open orders and tables continue unchanged')
          : (isAr ? 'تم إغلاق الوردية مع إبقاء الطلبات والطاولات المفتوحة كما هي' : 'Shift closed; open orders and tables were preserved'))
        : t('shiftClosed'),
      'success',
    );
    dismissClose();
    setCloseForm({ actual_amount: '', notes: '' });
    reloadShifts();
  };

  const closeShift = async () => {
    if (!closeTarget || !closeCurrent || actualCloseAmount === null || closing || closeSubmitRef.current) return;
    const autoReportScope=scopeForReport(closeTarget.branch_id);
    closeSubmitRef.current = true;
    setClosing(true);
    try {
      const { data, error: closeError } = await api.shifts.close({
        p_shift_id: closeTarget.id,
        p_actual_amount: actualCloseAmount,
        p_notes: closeForm.notes || null,
      });
      if (closeError) { show(closeError.message, 'error'); return; }
      const res = data as ShiftCloseResult | null;
      if (!res?.success) {
        if (res?.error === 'OPEN_ORDERS_BLOCK_SHIFT_CLOSE') {
          const block = {
            openOrderCount: Number(res.open_order_count ?? 0),
            openTableCount: Number(res.open_table_count ?? 0),
          };
          setCloseBlock(block);
          show(
            isAr
              ? `تعذر إغلاق الوردية: يوجد ${block.openOrderCount} طلب مفتوح/معلق على ${block.openTableCount} طاولة.`
              : `Shift close blocked: ${block.openOrderCount} open/held order(s) on ${block.openTableCount} table(s).`,
            'error',
          );
          return;
        }
        show(res?.detail || res?.error || t('error'), 'error');
        return;
      }
      await finishClose(res, false, autoReportScope);
    } finally {
      closeSubmitRef.current = false;
      setClosing(false);
    }
  };

  const closeShiftWithOpenOrders = async () => {
    if (!closeTarget || !closeCurrent || actualCloseAmount === null || closing || closeSubmitRef.current || !can('shifts.close_with_open_orders')) return;
    const autoReportScope=scopeForReport(closeTarget.branch_id);
    closeSubmitRef.current = true;
    setClosing(true);
    try {
      const { data, error: closeError } = await api.shifts.closeWithOpenOrders({
        p_shift_id: closeTarget.id,
        p_actual_amount: actualCloseAmount,
        p_notes: closeForm.notes || null,
      });
      if (closeError) { show(closeError.message, 'error'); return; }
      const res = data as ShiftCloseResult | null;
      if (!res?.success) {
        show(res?.detail || res?.error || t('error'), 'error');
        return;
      }
      await finishClose(res, true, autoReportScope);
    } finally {
      closeSubmitRef.current = false;
      setClosing(false);
    }
  };

  const handlePrintZReport = async (shift: Shift, format: 'thermal' | 'a4') => {
    if(printingRef.current)return;
    const scope=scopeForReport(shift.branch_id);
    if(!scope.current())return;
    printingRef.current=true;
    setPrintingId(shift.id);
    try {
      const summary=await fetchShiftClosingReportServer(shift.id);
      if(!scope.current()||summary.shiftId!==shift.id||summary.branchId!==shift.branch_id)throw Error('SHIFT_REPORT_SCOPE_MISMATCH');
      const reportCurrency=effectiveSettings(shift.branch_id)?.currency||currency;
      if(format==='thermal'){
        const result=await requestThermalShiftReportPrint({summary,currency:reportCurrency,lang,scope});
        if(!result.accepted){
          show(isAr?'تعذر تأكيد طباعة تقرير الوردية. راجع الطابعة وسجل الطباعة قبل إعادة الطلب.':'Shift report printing was not confirmed. Check the printer and print log before retrying.','warning');
        }else if(!result.preview){
          show(isAr?'تم إرسال Z-Report إلى محطة طباعة الكاشير':'Z-Report submitted to the cashier print station','success');
        }
        return;
      }
      if(!openInlineShiftReportPreview(buildA4ZReportHtml(summary,reportCurrency,lang),lang,scope))
        throw Error('PRINT_BRANCH_CHANGED');
    }catch(err:unknown){
      show(err instanceof Error?err.message:'Error generating report','error');
    }finally{
      printingRef.current=false;
      setPrintingId(null);
    }
  };

  const resolveCurrentBusinessDate = async () => {
    if (!targetBranchId) return dayDate;
    const { data, error: stateError } = await api.shifts.getCurrentBusinessDay({ p_branch_id: targetBranchId });
    const state = data as (RpcResult & { business_date?: string }) | null;
    if (!stateError && state?.success && state.business_date) return state.business_date;
    return targetOpenShift?.opened_at
      ? businessDateForShift(targetOpenShift.opened_at, targetBusinessDaySettings?.business_day_start || '00:00')
      : dayDate;
  };

  const printDayReport = async (reportDateOverride?: string, autoScope?: { branchId:string; scope:ReportPrintScope }) => {
    if (!targetBranchId) { show(t('selectBranchFirst'), 'error'); return; }
    if(printingRef.current)return;
    const requestedBranch=autoScope?.branchId||targetBranchId;
    const scope=autoScope?.scope||scopeForReport(requestedBranch);
    if(!scope.current())return;
    printingRef.current=true;
    try {
      const reportDate=reportDateOverride||await resolveCurrentBusinessDate();
      if(!scope.current())return;
      const report=await fetchDayClosingReportServer(requestedBranch,reportDate);
      if(!scope.current()||report.branchId!==requestedBranch||report.businessDate!==reportDate)throw Error('DAY_REPORT_SCOPE_MISMATCH');
      const funding = fundingAllowed ? await fetchDayTreasuryFunding(report,{current:scope.current,historyMinIso:history.minIso}) : undefined;
      if(!scope.current())return;
      const reportCurrency=effectiveSettings(requestedBranch)?.currency||currency;
      if(!openInlineShiftReportPreview(buildA4DayClosingReportHtml(report,reportCurrency,lang,funding),lang,scope))
        throw Error('PRINT_BRANCH_CHANGED');
    }catch(err:unknown){
      show(err instanceof Error?err.message:(isAr?'تعذر تحميل تقرير اليوم':'Could not load day report'),'error');
    }finally{printingRef.current=false;}
  };

  const closeDay = async () => {
    if (!targetBranchId || dayClosing) { if (!targetBranchId) show(t('selectBranchFirst'), 'error'); return; }
    const autoScope={branchId:targetBranchId,scope:scopeForReport(targetBranchId)};
    setDayClosing(true);
    try {
      const { data, error: closeError } = await api.shifts.dayClose({
        p_branch_id: targetBranchId,
        p_business_date: dayDate,
      });
      if (closeError) { show(closeError.message, 'error'); return; }
      const res = data as BusinessDayCloseResult | null;
      if (!res?.success) {
        if (res?.error === 'OPEN_SHIFTS_REMAIN') {
          show(isAr ? 'تعذر ترحيل اليوم مع الشفت المفتوح.' : 'Could not roll the day while the shift is open.', 'error');
          return;
        }
        if (res?.error === 'CURRENT_BUSINESS_DAY_ALREADY_CLOSED') {
          show(isAr ? 'اليومية الحالية مغلقة بالفعل؛ حدّث الصفحة لإظهار يوم العمل الجديد.' : 'The current business day is already closed; refresh to load the next workday.', 'error');
          return;
        }
        if (res?.error === 'NO_SHIFTS_FOR_DAY') {
          show(isAr ? 'لا توجد شفتات لهذا اليوم المالي، لذلك لا يمكن إغلاقه بوضع أول شفت/آخر شفت.' : 'No shifts exist for this business date, so shift-span day close cannot run.', 'error');
          return;
        }
        if (res?.error === 'BUSINESS_DAY_NOT_FINISHED') {
          show(isAr ? 'وقت نهاية اليوم المالي المحدد لم يأتِ بعد.' : 'The configured business-day end time has not been reached yet.', 'error');
          return;
        }
        if (res?.error === 'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW' || res?.error === 'SHIFT_DAY_BOUNDARY_REVIEW_REQUIRED') {
          show(isAr ? 'تحتاج الوردية أو الفترة التاريخية إلى مراجعة وتسوية قبل الإغلاق.' : 'The shift or historical period requires reconciliation before closing.', 'error');
          return;
        }
        if (res?.error === 'SCHEDULED_DAY_CLOSE_DUE') {
          show(isAr ? 'حان موعد الإغلاق المجدول. حدّث البيانات للتحقق من النتيجة.' : 'Scheduled close is due. Refresh to check the result.', 'error');
          return;
        }
        if (res?.error === 'SHIFT_CLOSE_DENIED') {
          show(isAr ? 'تحتاج صلاحية إغلاق الوردية لإغلاقها مع اليوم.' : 'Shift close permission is required to close both.', 'error');
          return;
        }
        show(res?.detail || res?.error || t('error'), 'error');
        return;
      }
      const closedBusinessDate = res.closed_business_date || dayDate;
      await logAudit('update', 'daily_closes', res.daily_close_id || '', {
        branch_id: targetBranchId,
        business_date: closedBusinessDate,
        already_closed: Boolean(res.already_closed),
        rolled_over: Boolean(res.rolled_over),
        shift_preserved: Boolean(res.shift_preserved),
        next_business_date: res.next_business_date || null,
      });
      if (res.next_business_date) setDayDate(res.next_business_date);
      show(res.rolled_over
        ? (isAr
          ? (res.shift_preserved === false ? `تم إغلاق يوم العمل ${closedBusinessDate} والوردية وبدء يوم جديد` : `تم إغلاق يوم العمل ${closedBusinessDate} وبدء يوم جديد مع استمرار الشفت الحالي بدون إغلاقه`)
          : (res.shift_preserved === false ? `Business day ${closedBusinessDate} and shift closed; a new day started` : `Business day ${closedBusinessDate} closed; a new day started while the current shift stayed open`))
        : res.already_closed
          ? (isAr ? 'اليوم مغلق بالفعل وتم تحميل نسخة الإغلاق الثابتة' : 'Day was already closed; immutable snapshot loaded')
          : (isAr ? 'تم إغلاق اليوم وحفظ التقرير الثابت' : 'Day closed and immutable snapshot saved'), 'success');
      setDayCloseModal(false);
      await reloadShifts();
      await printDayReport(closedBusinessDate,autoScope);
    } finally {
      setDayClosing(false);
    }
  };

  const filtered = joinedItems.filter((i) => {
    if (!search) return true;
    const s = search.toLowerCase();
    return i.id?.toLowerCase().includes(s) || i.cashier?.full_name?.toLowerCase().includes(s) || i.branch?.name?.toLowerCase().includes(s);
  });

  const actors = useMovementActors('shifts', items);
  const columns: Column<Shift>[] = [
    actors.column('cashier_id', lang === 'ar' ? 'فتح الوردية' : 'Opened by', lang === 'ar'),
    { key: 'opened_at', header: t('openedAt'), render: (r) => <span className="text-sm text-ui-muted">{formatDateTime(r.opened_at, lang)}</span> },
    { key: 'branch', header: t('branch'), render: (r) => <BranchBadge name={r.branch?.name || '-'} /> },

    { key: 'status', header: t('shiftStatus'), render: (r) => <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${r.status === 'open' ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-page-alt text-ui-muted'}`}>{t(r.status === 'open' ? 'open' : 'closed')}</span> },
    { key: 'opening_amount', header: t('openingAmount'), render: (r) => <span className="text-sm">{drawerValue(recordedAmount(r.opening_amount))}</span> },
    { key: 'expected_amount', header: t('expectedAmount'), render: (r) => <span className="text-sm">{drawerValue(getExpectedAmount(r))}</span> },
    { key: 'actual_amount', header: t('actualAmount'), render: (r) => <span className="text-sm">{r.status === 'open' ? (isAr ? 'لم يُعدّ' : 'Not counted') : drawerValue(recordedAmount(r.actual_amount))}</span> },
    { key: 'difference', header: t('difference'), render: (r) => <span className={`text-sm font-semibold ${r.status === 'open' || recordedAmount(r.difference) === null ? 'text-ui-muted' : Math.abs(r.difference) > 0.009 ? 'text-ui-danger' : 'text-ui-success'}`}>{r.status === 'open' ? '—' : drawerValue(recordedAmount(r.difference))}</span> },
    { key: 'closed_at', header: t('closedAt'), render: (r) => r.closed_at ? <span className="text-sm text-ui-subtle">{formatDateTime(r.closed_at, lang)}</span> : '-' },
    { key: 'actions', header: t('actions'), render: (r) => (
      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => handlePrintZReport(r, 'thermal')} disabled={printingId === r.id} className="p-1.5 rounded-md hover:bg-ui-info-soft text-ui-info transition" title={isAr ? 'طباعة إيصال Z-Report حراري' : 'Print Thermal Z-Report'}><Printer className="w-4 h-4" /></button>
        <button onClick={() => handlePrintZReport(r, 'a4')} disabled={printingId === r.id} className="p-1.5 rounded-md hover:bg-ui-primary-soft text-ui-primary transition" title={isAr ? 'طباعة تقرير إغلاق A4 تفصيلي' : 'Print A4 Full Closing Report'}><FileText className="w-4 h-4" /></button>
        {r.status === 'open' && can('shifts.close') && (
          <button onClick={() => { void openCloseModal(r); }} className="p-1.5 rounded-md hover:bg-ui-danger-soft text-ui-danger transition" title={isAr ? 'إغلاق الوردية' : t('closeShift')}><Square className="w-4 h-4" /></button>
        )}
      </div>
    )},
  ];

  const openShifts = items.filter((s) => s.status === 'open');
  const targetOpenShift = openShifts.find((s) => s.branch_id === targetBranchId) || null;

  return (
    <DesignSurface testId="shifts-page">
      <DesignPageHeader
        title={isAr ? 'إدارة الورديات واليومية' : t('shifts')}
        subtitle={isAr ? 'إدارة الورديات وتقارير الإغلاق وفق إعدادات نهاية يوم العمل' : 'Manage shifts and closing reports according to the branch day-end settings'}
        actions={<div className="flex flex-wrap gap-2">
          {(can('shifts.day_close') || can('shifts.report.shift')) && targetBranchId && (
            <Button variant="outline" onClick={() => { void printDayReport(); }}><FileText className="w-4 h-4" /> {isAr ? 'تقرير اليومية الكامل' : 'Full Day Report'}</Button>
          )}
          {can('shifts.day_close') && targetBranchId && (
            <Button variant="outline" onClick={() => {
              void (async () => {
                setDayDate(await resolveCurrentBusinessDate());
                setDayCloseModal(true);
              })();
            }}><CalendarCheck className="w-4 h-4" /> {isAr ? 'إغلاق اليوم' : 'Close Day'}</Button>
          )}
          {can('shifts.open') && !targetOpenShift && (
            <Button onClick={() => setOpenModal(true)}><Play className="w-4 h-4" /> {t('openShift')}</Button>
          )}
        </div>}
      />

      {[...new Set(openShifts.filter((shift) => {
        const review = autoCloseReviews?.[shift.branch_id];
        const settings = branchSettingsMap[shift.branch_id];
        return branchScope.selectedBranchIds.includes(shift.branch_id) && review && settings?.auto_close_shift_at_day_end && settings.business_day_mode === 'fixed_time'
          && new Date(shift.opened_at).getTime() <= new Date(review.checkedAt).getTime();
      }).map((shift) => shift.branch_id))].map((branchId) => (
        <DesignPanel key={branchId} testId="shift-auto-close-review" className="border-amber-200 bg-ui-warning-soft">
          <div role="status" className="flex items-start gap-3 text-ui-text">
            <AlertTriangle className="w-5 h-5 shrink-0 text-ui-warning" />
            <div>
              <p className="font-semibold">{isAr ? 'إغلاق الوردية يحتاج مراجعة' : 'Shift closing requires review'} · {branches.find((b) => b.id === branchId)?.name || t('branch')}</p>
              <p className="text-sm">{describeAutoCloseReview(autoCloseReviews[branchId].code, isAr)}</p>
              <p className="text-sm">{isAr ? 'راجع حركات الوردية وتقرير الإغلاق مع المسؤول المخوّل قبل أي تسوية. لم يتم تسجيل إغلاق جديد.' : 'Review shift movements and the closing report with an authorized manager before any reconciliation. No new closing was recorded.'}</p>
            </div>
          </div>
        </DesignPanel>
      ))}

      {openShifts.length > 0 && (
        <DesignPanel className="border-brand-200 dark:border-brand-800 bg-brand-50/50 dark:bg-brand-900/10" testId="shifts-open-banner">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-3"><Timer className="w-6 h-6 text-brand-600 dark:text-brand-400" /><div><p className="font-semibold text-brand-800 dark:text-brand-300">{t('open')} · {formatDateTime(openShifts[0].opened_at, lang)}</p><p className="text-sm text-brand-700 dark:text-brand-400">{t('expectedAmount')}: {drawerValue(getExpectedAmount(openShifts[0]))}</p></div></div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => handlePrintZReport(openShifts[0], 'thermal')}><Printer className="w-4 h-4" /> {isAr ? 'إيصال Z-Report' : 'Thermal Z-Report'}</Button>
              {can('shifts.close') && <Button variant="danger" size="sm" onClick={() => { void openCloseModal(openShifts[0]); }}><Square className="w-4 h-4" /> {isAr ? 'إغلاق الوردية' : t('closeShift')}</Button>}
            </div>
          </div>
        </DesignPanel>
      )}

      <DesignPanel testId="shifts-table-panel">
        <div data-testid="shifts-search-panel" className="mb-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <DesignSearch value={search} onChange={setSearch} className="flex-1" label={t('search')} placeholder={isAr ? 'بحث بالفرع أو الكاشير...' : 'Search by branch or cashier...'} testId="shifts-search" />
          </div>
        </div>
        <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} error={error} emptyMessage={t('noData')} />
        <DesignPagination loaded={items.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />
      </DesignPanel>

      <Modal open={openModal} onClose={() => setOpenModal(false)} title={t('openShift')}>
        <div className="space-y-4">
          <div className="p-4 bg-ui-page-alt rounded-lg text-sm text-ui-muted">{isAr ? `الفرع: ${branches.find((b) => b.id === (branchFilter || user?.branch_id))?.name || '-'}` : `Branch: ${branches.find((b) => b.id === (branchFilter || user?.branch_id))?.name || '-'}`}</div>
          <div className="rounded-lg border border-ui-border bg-ui-page-alt p-3 text-sm text-ui-muted">
            {isAr ? 'رصيد بداية الشفت ثابت = 0. خزنة الفرع المتراكمة مستقلة عن رصيد الشفت.' : 'Shift opening balance is fixed at 0. The cumulative branch treasury is tracked separately.'}
          </div>
          <Textarea label={t('notes')} value={openForm.notes} onChange={(e) => setOpenForm({ ...openForm, notes: e.target.value })} rows={2} />
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setOpenModal(false)}>{t('cancel')}</Button><Button onClick={openShift}><Play className="w-4 h-4" /> {t('openShift')}</Button></div>
        </div>
      </Modal>

      <Modal open={dayCloseModal} onClose={() => { if (!dayClosing) setDayCloseModal(false); }} title={isAr ? 'إغلاق اليوم المالي' : 'Financial Day Close'}>
        <div className="space-y-4">
          <div className="rounded-lg border border-ui-border bg-ui-page-alt p-4 text-sm text-ui-muted">
            {isAr
              ? (targetOpenShift
                ? (closesShiftWithDay ? 'سيتم إغلاق الوردية واليوم معًا وحفظ التقرير حتى لحظة الإغلاق. تبقى الطلبات المفتوحة دون تسوية، والنقدية الفعلية تحتاج جردًا.' : 'يمكن إغلاق يوم العمل الآن بدون إغلاق الشفت. سيتم حفظ التقرير حتى لحظة الإغلاق وبدء يوم جديد فورًا مع استمرار نفس الشفت والطلبات المفتوحة.')
                : 'إغلاق اليوم يحفظ نسخة ثابتة من الشفتات والمبيعات والمصروفات والمستخدمين ومشتريات الكاش.')
              : (targetOpenShift
                ? (closesShiftWithDay ? 'The shift and day close together, preserving the report boundary and open orders. Actual cash remains uncounted.' : 'You can close the business day without closing the shift. The report is frozen at the rollover boundary and a new day starts immediately with the same shift and open orders.')
                : 'Day close stores an immutable snapshot of shifts, sales, expenses, users and cash purchases.')}
          </div>
          <Input type="date" label={isAr ? 'تاريخ العمل' : 'Business Date'} value={dayDate} onChange={(e) => setDayDate(e.target.value)} />
          <div className="p-3 bg-ui-page-alt rounded-lg text-sm space-y-1">
            <div><span className="text-ui-muted">{isAr ? 'الفرع:' : 'Branch:'}</span>{' '}
              <strong>{branches.find((b) => b.id === targetBranchId)?.name || '-'}</strong>
            </div>
            {targetOpenShift && (
              <div><span className="text-ui-muted">{isAr ? 'اليوم الحالي:' : 'Current workday:'}</span>{' '}
                <strong>{closesShiftWithDay ? (isAr ? 'سيتم إغلاق الوردية مع اليومية' : 'The shift closes with the business day') : (isAr ? 'سيستمر نفس الشفت عند إغلاق اليومية وبدء اليوم التالي' : 'The same shift continues when this day rolls into the next one')}</strong>
              </div>
            )}
            <div><span className="text-ui-muted">{isAr ? 'إعداد نهاية اليوم:' : 'Day-boundary setting:'}</span>{' '}
              <strong>{targetBusinessDaySettings?.business_day_mode === 'shift_span'
                ? (isAr ? `بعد ${targetBusinessDaySettings?.business_day_start || '09:00'} ويُحفظ التاريخ النهائي بعد إغلاق الشفت` : `Cutoff ${targetBusinessDaySettings?.business_day_start || '09:00'}; final history is kept after shift close`)
                : (isAr ? `وقت ثابت ${targetBusinessDaySettings?.business_day_start || '00:00'} → ${targetBusinessDaySettings?.business_day_end || '00:00'}` : `Fixed ${targetBusinessDaySettings?.business_day_start || '00:00'} → ${targetBusinessDaySettings?.business_day_end || '00:00'}`)}</strong>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={dayClosing} onClick={() => setDayCloseModal(false)}>{t('cancel')}</Button>
            <Button variant="outline" disabled={dayClosing} onClick={() => { void printDayReport(); }}><FileText className="w-4 h-4" /> {isAr ? 'معاينة التقرير الكامل' : 'Preview Full Report'}</Button>
            <Button variant="danger" disabled={dayClosing} onClick={() => { void closeDay(); }}><CalendarCheck className="w-4 h-4" /> {targetOpenShift ? (closesShiftWithDay ? (isAr ? 'إغلاق اليوم والوردية' : 'Close Day & Shift') : (isAr ? 'إغلاق اليوم وبدء يوم جديد مع استمرار الشفت' : 'Close Day & Continue Shift')) : (isAr ? 'تأكيد إغلاق اليوم وطباعة التقرير' : 'Close Day & Print')}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={closeCurrent} onClose={() => { if (!closing) dismissClose(); }} title={isAr ? 'إغلاق الوردية' : t('closeShift')}>
        {closeTarget && <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="p-3 bg-ui-page-alt rounded-lg"><p className="text-xs text-ui-subtle mb-1">{t('openingAmount')}</p><p className="font-semibold">{drawerValue(recordedAmount(closeTarget.opening_amount))}</p></div>
            <div className="p-3 bg-ui-primary-soft rounded-lg"><p className="text-xs text-ui-subtle mb-1">{t('expectedAmount')}</p><p className="font-semibold text-ui-primary">{drawerValue(closeExpected)}</p></div>
            <div className="p-3 bg-ui-page-alt rounded-lg"><p className="text-xs text-ui-subtle mb-1">{isAr ? 'صافي حركة الدرج' : 'Net drawer movement'}</p><p className="font-semibold">{drawerValue(closeExpected === null || recordedAmount(closeTarget.opening_amount) === null ? null : closeExpected - closeTarget.opening_amount)}</p></div>
          </div>

          {closeBlock && <div className="rounded-lg border border-ui-danger/30 bg-ui-danger-soft p-4 text-sm">
            <div className="flex items-start gap-2"><AlertTriangle className="w-5 h-5 text-ui-danger shrink-0 mt-0.5" /><div><p className="font-semibold text-ui-danger">{isAr ? 'توجد طلبات مفتوحة في الفرع' : 'Open orders remain in the branch'}</p><p className="mt-1 text-ui-muted">{isAr ? `يوجد ${closeBlock.openOrderCount} طلب مفتوح/معلق مرتبط بـ ${closeBlock.openTableCount} طاولة. يمكنك تسويتها أولًا، أو استخدام صلاحية إغلاق الوردية مع إبقاء الطلبات المفتوحة إذا كانت ممنوحة لك.` : `${closeBlock.openOrderCount} open/held order(s) remain on ${closeBlock.openTableCount} table(s). Resolve them first, or use the separately-permitted close-with-open-orders action if you have it.`}</p></div></div>
          </div>}

          <div className="flex gap-2"><Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => handlePrintZReport(closeTarget, 'thermal')}><Printer className="w-4 h-4" /> {isAr ? 'معاينة إيصال Z-Report' : 'Preview Thermal'}</Button><Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => handlePrintZReport(closeTarget, 'a4')}><FileText className="w-4 h-4" /> {isAr ? 'معاينة تقرير A4' : 'Preview A4'}</Button></div>
          <Input type="number" step="0.01" label={isAr ? 'رصيد الدرج الفعلي عند الإغلاق (يسمح بالسالب) *' : 'Actual drawer balance (negative allowed) *'} value={closeForm.actual_amount} onChange={(e) => setCloseForm({ ...closeForm, actual_amount: e.target.value })} />
          <Textarea label={isAr ? 'ملاحظات إغلاق الوردية' : t('notes')} value={closeForm.notes} onChange={(e) => setCloseForm({ ...closeForm, notes: e.target.value })} rows={2} />
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button variant="secondary" disabled={closing} onClick={dismissClose}>{t('cancel')}</Button>
            {closeBlock && can('shifts.close') && can('shifts.close_with_open_orders') && (
              <Button variant="outline" disabled={closing || actualCloseAmount === null} onClick={closeShiftWithOpenOrders}>
                <Square className="w-4 h-4" /> {isAr ? 'إغلاق الوردية مع إبقاء الطلبات المفتوحة' : 'Close Shift & Keep Open Orders'}
              </Button>
            )}
            <Button variant="danger" disabled={closing || actualCloseAmount === null} onClick={closeShift}><Square className="w-4 h-4" /> {isAr ? 'تأكيد إغلاق الوردية' : t('closeShift')}</Button>
          </div>
        </div>}
      </Modal>
    </DesignSurface>
  );
}
