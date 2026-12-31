import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { getActiveBranchId } from '@/lib/activeBranch';
import { useMovementActors } from '@/hooks/useMovementActors';
import { useEffect, useState, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { Landmark, ArrowLeftRight, PiggyBank, HandCoins, Wallet, FileText } from 'lucide-react';
import * as api from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader, DesignPanel, DesignPagination } from '@/components/design';
import { RegisterWorkspace } from '@/components/design/RegisterWorkspace';
import { StatCard } from '@/components/PageHeader';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Input, Select, Textarea } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { escapeHtml, formatCurrency, formatDateTime } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useSettings } from '@/context/SettingsContext';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import type { TreasurySource, TreasuryTransaction } from '@/lib/types';
import { buildA4DayClosingReportHtml, fetchDayClosingReportServer } from '@/features/trade/services/dayClosingReport';
import { fetchDayTreasuryFunding } from '@/features/trade/services/dayTreasuryFunding';
import { dismissInvalidInlineShiftReportPreview, openInlineShiftReportPreview, type ReportPrintScope } from '@/features/trade/services/shiftReportPrint';

type ModalType = 'transfer' | 'deposit' | 'withdrawal' | null;
type TreasuryScopeView = 'branch' | 'main';

interface TreasuryMovementRow {
  journal_entry_id: string;
  created_at: string;
  reference_type: string;
  reference_id: string | null;
  reference_number: string | null;
  description: string | null;
  cash_effect: number;
  bank_effect: number;
  total_effect: number;
}

interface TreasuryDayCloseRow {
  id?: string;
  daily_close_id: string;
  business_date: string;
  closed_at: string;
  movement_until: string;
  is_latest: boolean;
  cash_sales: number;
  bank_sales: number;
  credit_sales: number;
  net_sales: number;
  expenses: number;
  cash_purchases: number;
  cash_balance_after_close: number;
  bank_balance_after_close: number;
  total_balance_after_close: number;
  cash_movement_after_close: number;
  bank_movement_after_close: number;
  total_movement_after_close: number;
  cash_balance_after_movement: number;
  bank_balance_after_movement: number;
  total_balance_after_movement: number;
  movement_details: TreasuryMovementRow[];
}

interface ScopedTreasuryDayCloseRow extends TreasuryDayCloseRow { branch_id: string; }

interface TreasuryDailyDisplayRow extends ScopedTreasuryDayCloseRow {
  opening_balance: number;
  day_net: number;
  closing_balance: number;
}

export function TreasuryPage() {
  const { user } = useAuth();
  const scope = useBranchScope();
  const can = useCan();
  const history = useHistoryAccess();
  const { show } = useToast();
  const { lang } = useLanguage();
  const pending = useRef(new Set<string>());
  const priorScope = useRef<string | null>(null);
  // A treasury workspace must never retain another actor's or branch's visible balances.
  const scopeKey = !user?.id || scope.loading || !can('accounts.view') ? null : JSON.stringify([user.id, user.role, scope.scopeKey, scope.actionBranchId,
    can('accounting.treasury.transfer'), can('accounting.treasury.main_cash.pay'),
    can('accounting.treasury.deposit'), can('accounting.treasury.withdraw'), history.minIso ?? null]);
  useEffect(() => {
    const retired = priorScope.current;
    priorScope.current = scopeKey;
    if (retired && retired !== scopeKey && pending.current.delete(retired)) {
      show(lang === 'ar'
        ? 'تم إرسال حركة الخزنة قبل تغيير الفرع أو الحساب. تحقق من الحركة في الفرع الأصلي قبل إعادة المحاولة.'
        : 'A treasury request was sent before the branch or account changed. Verify the transaction in the original branch before retrying.', 'error');
    }
  }, [scopeKey, lang, show]);
  const reportPending = useCallback((key: string, active: boolean) => {
    if (active) pending.current.add(key);
    else pending.current.delete(key);
  }, []);
  if (!scopeKey || !user?.id) return null;
  return <TreasuryWorkspace key={scopeKey} scopeKey={scopeKey} actorId={user.id} reportPending={reportPending} />;
}

function TreasuryWorkspace({ scopeKey, actorId, reportPending }: { scopeKey: string; actorId: string; reportPending: (key: string, pending: boolean) => void }) {
  const { t, lang } = useLanguage();
  const { user, session, loading: authLoading } = useAuth();
  const { show } = useToast();
  const branchScope = useBranchScope();
  const can = useCan();
  const history = useHistoryAccess();
  const { effectiveSettings } = useSettings();
  const branches = branchScope.organizationBranches;
  const isAr = lang === 'ar';

  const [balances, setBalances] = useState<TreasurySource[]>([]);
  const [accountScope, setAccountScope] = useState<{ branchId: string | null; accounts: TreasurySource[] }>({ branchId: null, accounts: [] });
  const [loading, setLoading] = useState(true);
  const [overviewFailed, setOverviewFailed] = useState({ accounts: false, closes: false });
  const [dayCloses, setDayCloses] = useState<ScopedTreasuryDayCloseRow[]>([]);
  const [treasuryView, setTreasuryView] = useState<TreasuryScopeView>('branch');

  const effectiveBranchFilter = branchScope.actionBranchId;
  const accounts = accountScope.branchId === effectiveBranchFilter ? accountScope.accounts : [];
  const currency = effectiveSettings(effectiveBranchFilter)?.currency || 'EGP';
  const mainTreasury = balances.find((b) => b.scope === 'organization' && b.kind === 'main_cash');
  const mainTreasuryBalance = Number(mainTreasury?.balance || 0);
  const scopedBranchList = branchScope.selectedBranchIds.join(',');
  const transactionScope = treasuryView === 'main'
    ? (mainTreasury?.id ? `from_account_id.eq.${mainTreasury.id},to_account_id.eq.${mainTreasury.id}` : undefined)
    : (branchScope.selectedBranchIds.length > 0
      ? `branch_id.in.(${scopedBranchList}),from_branch_id.in.(${scopedBranchList}),to_branch_id.in.(${scopedBranchList})`
      : undefined);
  const { rows: transactions, loading: txLoading, error: txError, total: txTotal, hasMore: txHasMore, loadMore: loadMoreTx, loadingMore: loadingMoreTx, refresh: reloadTx } = usePaginatedRows<TreasuryTransaction>({
    table: 'treasury_transactions',
    select: '*, from_account:treasury_accounts!from_account_id(account_name,branch_id,scope,kind), to_account:treasury_accounts!to_account_id(account_name,branch_id,scope,kind)',
    order: { column: 'created_at', ascending: false },
    or: transactionScope,
    min: history.minIso ? { column: 'created_at', value: history.minIso } : undefined,
    pageSize: 100,
    enabled: treasuryView === 'main' ? !!mainTreasury?.id : branchScope.selectedBranchIds.length > 0,
  });

  const [modal, setModal] = useState<ModalType>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ from_account_id: '', to_account_id: '', account_id: '', amount: '', notes: '' });

  const overviewRequest = useRef(0);
  const mounted = useRef(true);
  const reportRequest = useRef(0);
  const [reportLoadingKey, setReportLoadingKey] = useState<string | null>(null);
  const reportActor = !authLoading && user?.is_active === true && user.id === actorId
    && session?.user.id === actorId && !!session.access_token ? actorId : '';
  const reportPermission = user?.role === 'super_admin' || can('shifts.day_close') || can('shifts.report.shift');
  const reportAllowed = !!reportActor && can('accounts.view') && reportPermission && !branchScope.loading && treasuryView === 'branch';
  const reportCurrencies = JSON.stringify(branchScope.selectedBranchIds.map(id => [id, effectiveSettings(id)?.currency ?? null]));
  const reportKey = JSON.stringify([scopeKey, reportActor, reportAllowed, [...branchScope.selectedBranchIds].sort(), getActiveBranchId(), reportCurrencies, lang]);
  const reportContext = useRef({ key: reportKey, session, generation: 0, actor: reportActor, allowed: reportAllowed, branches: branchScope.selectedBranchIds });
  reportContext.current = {
    key: reportKey, session, generation: reportContext.current.generation + (reportContext.current.key === reportKey && reportContext.current.session === session ? 0 : 1),
    actor: reportActor, allowed: reportAllowed, branches: branchScope.selectedBranchIds,
  };
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      overviewRequest.current += 1;
      reportRequest.current += 1;
      dismissInvalidInlineShiftReportPreview();
    };
  }, []);
  useLayoutEffect(() => { setReportLoadingKey(null); }, [reportKey, session]);
  useLayoutEffect(() => { dismissInvalidInlineShiftReportPreview(); });
  const scopeForReport = (branchId: string, request: number): ReportPrintScope => {
    const active = getActiveBranchId(), generation = reportContext.current.generation;
    return { actorId: reportActor, current: () => Boolean(mounted.current && reportActor
      && reportRequest.current === request && reportContext.current.generation === generation
      && reportContext.current.actor === reportActor && reportContext.current.allowed
      && reportContext.current.branches.includes(branchId) && getActiveBranchId() === active) };
  };
  const loadOverview = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++overviewRequest.current;
    setLoading(true);
    setOverviewFailed({ accounts: false, closes: false });
    try {
      if (branchScope.selectedBranchIds.length === 0) {
        setBalances([]);
        setAccountScope({ branchId: null, accounts: [] });
        setDayCloses([]);
        return;
      }

      const overviewResults = await Promise.all(branchScope.selectedBranchIds.map(async (branchId) => {
        const [accountsRead, closeRead] = await Promise.allSettled([
          api.accounting.getAccessibleTreasuryAccounts({ p_branch_id: branchId }),
          api.accounting.getBranchTreasuryDayCloseReconciliation({ p_branch_id: branchId, p_limit: 60 }),
        ]);
        const accountsResult = accountsRead.status === 'fulfilled' ? accountsRead.value : null;
        const closeResult = closeRead.status === 'fulfilled' ? closeRead.value : null;
        const closePayload = closeResult?.data as { success?: boolean; rows?: TreasuryDayCloseRow[] } | null;
        return {
          branchId,
          sources: !accountsResult?.error && Array.isArray(accountsResult?.data) ? accountsResult.data as TreasurySource[] : [],
          closes: !closeResult?.error && closePayload?.success && Array.isArray(closePayload.rows) ? closePayload.rows : [],
          accountsFailed: !accountsResult || !!accountsResult.error || !Array.isArray(accountsResult.data),
          closesFailed: !closeResult || !!closeResult.error || !closePayload?.success || !Array.isArray(closePayload.rows),
        };
      }));

      if (!mounted.current || request !== overviewRequest.current) return;
      setOverviewFailed({ accounts: overviewResults.some(result => result.accountsFailed), closes: overviewResults.some(result => result.closesFailed) });
      const sourceMap = new Map<string, TreasurySource>();
      for (const result of overviewResults) {
        for (const source of result.sources) sourceMap.set(source.id, source);
      }
      setBalances([...sourceMap.values()]);
      setDayCloses(
        overviewResults
          .flatMap((result) => result.closes.map((row) => ({ ...row, branch_id: result.branchId })))
          .sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at))),
      );

      const actionSources = overviewResults.find((result) => result.branchId === effectiveBranchFilter)?.sources || [];
      setAccountScope({ branchId: effectiveBranchFilter, accounts: actionSources });
    } finally {
      if (mounted.current && request === overviewRequest.current) setLoading(false);
    }
  }, [branchScope.selectedBranchIds, effectiveBranchFilter]);

  useEffect(() => { void loadOverview(); }, [loadOverview]);

  const openDayCloseDetail = async (row: ScopedTreasuryDayCloseRow) => {
    if (!reportAllowed || !branchScope.selectedBranchSet.has(row.branch_id)) return;
    const request = ++reportRequest.current;
    setReportLoadingKey(null);
    dismissInvalidInlineShiftReportPreview();
    const scope = scopeForReport(row.branch_id, request);
    if (!scope.current()) return;
    const reportCurrency = effectiveSettings(row.branch_id)?.currency;
    if (!row.daily_close_id || !/^\d{4}-\d{2}-\d{2}$/.test(row.business_date) || !reportCurrency) {
      show(isAr ? 'تعذر التحقق من الإغلاق المحفوظ أو عملة الفرع. راجع الإغلاق ثم أعد المحاولة.' : 'The saved closing or branch currency could not be verified. Review the closing and retry.', 'error');
      return;
    }
    setReportLoadingKey(row.daily_close_id);
    try {
      const report = await fetchDayClosingReportServer(row.branch_id, row.business_date);
      if (!scope.current()) return;
      if (report.branchId !== row.branch_id || report.businessDate !== row.business_date || report.dailyCloseStatus !== 'closed' || !report.snapshot) {
        show(isAr ? 'لم يتأكد تقرير الإغلاق المحفوظ لهذا الفرع والتاريخ. لم تُعرض بيانات بديلة.' : 'The saved closing report for this branch and date could not be verified. No substitute data was displayed.', 'error');
        return;
      }
      const funding = await fetchDayTreasuryFunding(report,{current:scope.current,historyMinIso:history.minIso});
      if (!scope.current()) return;
      const currencyNotice = isAr
        ? `عملة العرض من إعدادات الفرع الحالية: ${reportCurrency}. عملة الإغلاق وقت التسجيل غير متاحة؛ لم تُحوّل الأرقام.`
        : `Display currency (current branch settings): ${reportCurrency}. Original recorded currency is unavailable; amounts have not been converted.`;
      const html = buildA4DayClosingReportHtml(report, reportCurrency, lang, funding).replace('</h1>',
        `</h1><p data-display-currency-source="current-branch" style="font-size:11px;color:#475569">${escapeHtml(currencyNotice)}</p>`);
      if (!openInlineShiftReportPreview(html, lang, scope) && scope.current()) {
        show(isAr ? 'تعذر فتح معاينة تقرير إغلاق اليوم. حاول مرة أخرى.' : 'Could not open the day-closing report preview. Try again.', 'error');
      }
    } catch (err: unknown) {
      if (scope.current()) show(err instanceof Error ? err.message : (isAr ? 'تعذر تحميل تقرير إغلاق اليوم' : 'Could not load day-closing report'), 'error');
    } finally {
      if (scope.current()) setReportLoadingKey(null);
    }
  };

  const openModal = (m: Exclude<ModalType, null>) => {
    if (m === 'transfer' && !can('accounting.treasury.transfer')) return;
    if (m === 'deposit' && !can('accounting.treasury.deposit')) return;
    if (m === 'withdrawal' && !can('accounting.treasury.withdraw')) return;
    setForm({ from_account_id: '', to_account_id: '', account_id: '', amount: '', notes: '' });
    setModal(m);
  };

  const submit = async () => {
    if (!mounted.current || saving || !modal) return;
    if (modal === 'transfer' && !can('accounting.treasury.transfer')) return;
    if (modal === 'deposit' && !can('accounting.treasury.deposit')) return;
    if (modal === 'withdrawal' && !can('accounting.treasury.withdraw')) return;
    const amount = Number(form.amount);
    if (!amount || amount <= 0) { show(t('required'), 'error'); return; }
    if (!effectiveBranchFilter) { show(t('filterByBranch'), 'error'); return; }
    const targetIds = modal === 'transfer' ? [form.from_account_id, form.to_account_id] : [form.account_id];
    if (!targetIds.every((id) => accounts.some((account) => account.id === id))) {
      show(t('selectAccount'), 'error'); return;
    }
    if (modal === 'transfer' ? !form.from_account_id || !form.to_account_id : !form.account_id) { show(t('required'), 'error'); return; }
    setSaving(true);
    reportPending(scopeKey, true);
    try {
      let result: { data: unknown; error: { message: string } | null };
      if (modal === 'transfer') {
        result = await api.accounting.processTreasuryTransferV2({
          p_from_account_id: form.from_account_id,
          p_to_account_id: form.to_account_id,
          p_amount: amount,
          p_notes: form.notes || null,
        });
      } else if (modal === 'deposit') {
        result = await api.accounting.processTreasuryDeposit({
          p_branch_id: effectiveBranchFilter,
          p_account_id: form.account_id,
          p_amount: amount,
          p_notes: form.notes || null,
        });
      } else {
        result = await api.accounting.processTreasuryWithdrawal({
          p_branch_id: effectiveBranchFilter,
          p_account_id: form.account_id,
          p_amount: amount,
          p_notes: form.notes || null,
        });
      }
      if (!mounted.current) return;
      const { data, error } = result as { data: { success: boolean; error?: string; detail?: string; reference_number?: string } | null; error: { message: string } | null };
      if (error) { show(error.message, 'error'); return; }
      if (!data?.success) { show(data?.detail || data?.error || t('error'), 'error'); return; }
      show(`${formatCurrency(amount, currency, lang)} (${data.reference_number || ''})`, 'success');
      await logAudit('create', 'treasury_transactions', undefined, { type: modal, amount, reference: data.reference_number }, { actorId, isCurrent: () => mounted.current });
      if (!mounted.current) return;
      setModal(null);
      void loadOverview();
      reloadTx();
    } catch {
      if (mounted.current) show(isAr ? 'تعذر تأكيد نتيجة الحركة. تحقق من الفرع الأصلي قبل إعادة المحاولة.' : 'Could not confirm the transaction. Verify the original branch before retrying.', 'error');
    } finally {
      if (mounted.current) { reportPending(scopeKey, false); setSaving(false); }
    }
  };

  const localAccounts = useMemo(() => balances.filter(
    (a) => a.scope === 'branch' && branchScope.selectedBranchSet.has(a.branch_id),
  ), [balances, branchScope.selectedBranchSet]);
  const totalCash = localAccounts.filter((b) => b.account_type === 'cash').reduce((s, b) => s + Number(b.balance), 0);
  const totalBank = localAccounts.filter((b) => b.account_type === 'bank').reduce((s, b) => s + Number(b.balance), 0);
  const dailyRows = useMemo<TreasuryDailyDisplayRow[]>(() => {
    // The overall cards are aggregate totals; each daily row belongs to a
    // specific branch. A previous day and latest live balance must use that
    // same branch, even when the displayed dates interleave.
    const liveByBranch = new Map<string, { cash: number; bank: number }>();
    for (const account of localAccounts) {
      const totals = liveByBranch.get(account.branch_id) ?? { cash: 0, bank: 0 };
      if (account.account_type === 'cash') totals.cash += Number(account.balance);
      if (account.account_type === 'bank') totals.bank += Number(account.balance);
      liveByBranch.set(account.branch_id, totals);
    }
    const previousByRow = new Map<ScopedTreasuryDayCloseRow, ScopedTreasuryDayCloseRow>();
    const latestByBranch = new Map<string, ScopedTreasuryDayCloseRow>();
    for (const row of [...dayCloses].sort((a, b) => a.business_date.localeCompare(b.business_date))) {
      const previous = latestByBranch.get(row.branch_id);
      if (previous) previousByRow.set(row, previous);
      latestByBranch.set(row.branch_id, row);
    }
    return dayCloses.map(row => {
      const previousClose = previousByRow.get(row);
      const dayNet = Number(row.net_sales || 0)
        - Number(row.credit_sales || 0)
        - Number(row.expenses || 0)
        - Number(row.cash_purchases || 0);
      const openingBalance = previousClose
        ? Number(previousClose.total_balance_after_close || 0)
        : Number(row.total_balance_after_close || 0) - dayNet;
      const live = liveByBranch.get(row.branch_id);
      const closingBalance = row.is_latest
        ? (live?.cash ?? 0) + (live?.bank ?? 0)
        : Number(row.total_balance_after_close || 0);
      return {
        ...row,
        opening_balance: openingBalance,
        day_net: dayNet,
        closing_balance: closingBalance,
      };
    });
  }, [dayCloses, localAccounts]);
  const unavailable = isAr ? 'غير متاح' : 'Unavailable';
  const accountsDisplayError = overviewFailed.accounts ? unavailable : null;
  const closeDisplayError = overviewFailed.accounts || overviewFailed.closes ? unavailable : null;
  const displayedBalances = treasuryView === 'main'
    ? (mainTreasury ? [mainTreasury] : [])
    : localAccounts;
  const accountLabel = (a: TreasurySource) => {
    if (a.scope === 'organization') return isAr ? 'الخزنة الرئيسية' : 'Main Treasury';
    return `${a.branch_name || ''} - ${a.account_name}`.replace(/^ - /, '');
  };

  const balanceColumns: Column<TreasurySource>[] = [
    { key: 'account_name', header: t('accountName'), render: (b) => <span className="font-medium text-ui-text">{b.account_name}</span> },
    { key: 'account_type', header: t('accountType'), render: (b) => <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${b.account_type === 'cash' ? 'bg-ui-warning-soft text-ui-warning' : 'bg-ui-info-soft text-ui-info dark:text-ui-info'}`}>{b.account_type === 'cash' ? t('cash') : t('bank')}</span> },
    { key: 'account_number', header: t('accountCode'), render: (b) => <span className="font-mono text-xs">{b.code || '-'}</span> },
    { key: 'opening_balance', header: t('openingBalance'), render: (b) => formatCurrency(b.opening_balance, currency, lang) },
    { key: 'balance', header: t('balance'), render: (b) => <span className="font-semibold text-ui-success dark:text-ui-success">{formatCurrency(b.balance, currency, lang)}</span> },
  ];

  const actors = useMovementActors('treasury_transactions', transactions);
  const txColumns: Column<TreasuryTransaction>[] = [
    actors.column('created_by', lang === 'ar' ? 'منفّذ الحركة' : 'Performed by', lang === 'ar'),
    { key: 'created_at', header: t('date'), mobilePriority: true, render: (tx) => formatDateTime(tx.created_at, lang) },
    { key: 'transaction_type', header: t('referenceType'), mobilePriority: true, render: (tx) => (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${tx.transaction_type === 'deposit' ? 'bg-ui-success-soft text-ui-success dark:text-ui-success' : tx.transaction_type === 'withdrawal' ? 'bg-ui-danger-soft text-ui-danger dark:text-ui-danger' : 'bg-ui-info-soft text-ui-info dark:text-ui-info'}`}>
        {{ transfer: t('transfer'), deposit: t('deposit'), withdrawal: t('withdrawal') }[tx.transaction_type]}
      </span>
    ) },
    { key: 'reference_number', header: t('entryNumber'), mobilePriority: true, render: (tx) => <span className="font-mono text-xs">{tx.reference_number || '-'}</span> },
    { key: 'from', header: t('fromAccount'), render: (tx) => tx.from_account?.account_name || '-' },
    { key: 'to', header: t('toAccount'), render: (tx) => tx.to_account?.account_name || '-' },
    { key: 'amount', header: t('amount'), mobilePriority: true, render: (tx) => <span className="font-semibold text-ui-text">{formatCurrency(tx.amount, currency, lang)}</span> },
  ];
  const dailyColumns: Column<TreasuryDailyDisplayRow>[] = [
    { key: 'business_date', header: isAr ? 'التاريخ' : 'Date', render: (row) => <span className="font-bold text-ui-text">{row.business_date}</span> },
    ...(branchScope.isAggregate ? [{
      key: 'branch_id' as const, header: isAr ? 'الفرع' : 'Branch',
      render: (row: TreasuryDailyDisplayRow) => {
        const branch = branches.find(b => b.id === row.branch_id);
        return (isAr ? branch?.name : branch?.name_en || branch?.name) || row.branch_id;
      },
    }] : []),
    { key: 'opening_balance', header: isAr ? 'رصيد أول' : 'Opening', render: (row) => formatCurrency(row.opening_balance, currency, lang) },
    { key: 'net_sales', header: isAr ? 'المبيعات' : 'Sales', render: (row) => formatCurrency(row.net_sales, currency, lang) },
    { key: 'credit_sales', header: isAr ? 'الآجل' : 'Credit', render: (row) => formatCurrency(row.credit_sales, currency, lang) },
    { key: 'expenses', header: isAr ? 'المصروفات' : 'Expenses', render: (row) => formatCurrency(row.expenses, currency, lang) },
    { key: 'cash_purchases', header: isAr ? 'المشتريات' : 'Purchases', render: (row) => formatCurrency(row.cash_purchases, currency, lang) },
    { key: 'day_net', header: isAr ? 'صافي اليوم' : 'Day net', render: (row) => <span className="font-black text-ui-text">{formatCurrency(row.day_net, currency, lang)}</span> },
    { key: 'cash_sales', header: isAr ? 'كاش' : 'Cash', render: (row) => formatCurrency(row.cash_sales, currency, lang) },
    { key: 'bank_sales', header: isAr ? 'بنك' : 'Bank', render: (row) => formatCurrency(row.bank_sales, currency, lang) },
    { key: 'closing_balance', header: isAr ? 'رصيد آخر' : 'Closing', render: (row) => <span className={`font-black ${row.is_latest ? 'text-ui-primary' : 'text-ui-text'}`}>{formatCurrency(row.closing_balance, currency, lang)}</span> },
    { key: 'report', header: isAr ? 'تقرير اليوم' : 'Day report', render: (row) => (
      <Button size="sm" variant="outline" disabled={!reportAllowed || reportLoadingKey === row.daily_close_id} onClick={() => { void openDayCloseDetail(row); }}>
        <FileText className="h-4 w-4" /> {reportLoadingKey === row.daily_close_id ? (isAr ? 'جارٍ تحميل التقرير…' : 'Loading report…') : (isAr ? 'تقرير اليوم' : 'Day report')}
      </Button>
    ) },
  ];

  return (
    <DesignSurface testId="treasury-page">
      <DesignPageHeader
        title={t('treasury')}
        subtitle={t('treasuryTransactions')}
        primaryAction={can('accounting.treasury.deposit') ? (
          <Button size="sm" onClick={() => openModal('deposit')}><PiggyBank className="w-4 h-4" /> {t('deposit')}</Button>
        ) : undefined}
        actions={(can('accounting.treasury.withdraw') || can('accounting.treasury.transfer')) ? (
          <div className="flex flex-wrap gap-2">
            {can('accounting.treasury.withdraw') && (
              <Button size="sm" variant="warning" onClick={() => openModal('withdrawal')}><HandCoins className="w-4 h-4" /> {t('withdrawal')}</Button>
            )}
            {can('accounting.treasury.transfer') && (
              <Button size="sm" variant="outline" onClick={() => openModal('transfer')}><ArrowLeftRight className="w-4 h-4" /> {t('transfer')}</Button>
            )}
          </div>
        ) : undefined}
      />

      <RegisterWorkspace testId="treasury-register" label={t('treasury')} toolbarTestId="treasury-register-tools" toolbar={<>
      <DesignPanel testId="treasury-scope-switch-panel" presentation="inline" className="shrink-0">
        <div className="flex flex-nowrap gap-2 whitespace-nowrap">
          <Button size="sm" variant={treasuryView === 'branch' ? 'primary' : 'outline'} onClick={() => setTreasuryView('branch')}>
            <Wallet className="h-4 w-4" /> {isAr ? 'خزنة الفرع' : 'Branch Treasury'}
          </Button>
          <Button size="sm" variant={treasuryView === 'main' ? 'primary' : 'outline'} onClick={() => setTreasuryView('main')}>
            <PiggyBank className="h-4 w-4" /> {isAr ? 'الخزنة الرئيسية' : 'Main Treasury'}
          </Button>
        </div>
      </DesignPanel>

      {branches.length > 0 && (
        <DesignPanel testId="treasury-branch-panel" presentation="inline" className="shrink-0">
          <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
            {branchScope.isAggregate || !effectiveBranchFilter ? <>
            <label className="text-sm font-medium text-ui-muted">{t('filterByBranch')}</label>
            <select aria-label={t('filterByBranch')} value={effectiveBranchFilter || ''} onChange={(e) => branchScope.selectOnlyBranch(e.target.value)}
              className="min-w-0 flex-1 sm:flex-none px-3 py-2 rounded-lg text-sm border border-ui-border bg-ui-surface text-ui-text">
              <option value="" disabled>{t('filterByBranch')}</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{isAr ? b.name : (b.name_en || b.name)}</option>)}
            </select>
            </> : (
              <p className="whitespace-nowrap text-sm text-ui-text" data-testid="treasury-active-branch">
                <span className="font-medium text-ui-muted">{isAr ? 'الفرع النشط:' : 'Active branch:'}</span>{' '}
                <span className="font-semibold">{branches.find(b => b.id === effectiveBranchFilter)?.[isAr ? 'name' : 'name_en'] || branches.find(b => b.id === effectiveBranchFilter)?.name || effectiveBranchFilter}</span>
                <span className="ms-2 text-xs text-ui-muted">{isAr ? 'لتغيير الفرع، استخدم محدد الفروع العام.' : 'Use the main branch selector to change branches.'}</span>
              </p>
            )}
          </div>
        </DesignPanel>
      )}
      </>}>
      <div className="premier-finance-summary" data-testid="treasury-summary-strip">
        <StatCard title={isAr ? 'إجمالي خزائن الفرع' : 'Branch treasury total'} value={loading ? '-' : overviewFailed.accounts ? unavailable : formatCurrency(totalCash + totalBank, currency, lang)} icon={<Wallet className="w-5 h-5" />} color="brand" />
        <StatCard title={isAr ? 'خزنة الفرع' : 'Branch cash'} value={loading ? '-' : overviewFailed.accounts ? unavailable : formatCurrency(totalCash, currency, lang)} icon={<HandCoins className="w-5 h-5" />} color="amber" />
        <StatCard title={t('bank')} value={loading ? '-' : overviewFailed.accounts ? unavailable : formatCurrency(totalBank, currency, lang)} icon={<Landmark className="w-5 h-5" />} color="blue" />
        <StatCard title={isAr ? 'الخزنة الرئيسية' : 'Main Treasury'} value={loading ? '-' : overviewFailed.accounts ? unavailable : formatCurrency(mainTreasuryBalance, currency, lang)} icon={<PiggyBank className="w-5 h-5" />} color="purple" />
      </div>
      {/* Stacked treasury registers share the page's vertical scroll; a viewport-sized
          row cap would otherwise shrink the later tables to one visible row. */}
      <DesignPanel presentation="register" title={treasuryView === 'main' ? (isAr ? 'رصيد الخزنة الرئيسية' : 'Main treasury balance') : t('treasuryBalances')} testId="treasury-balances-panel">
        <DataTable internalScroll={false} renderDesktopTable={renderPremierDesktopTable} columns={balanceColumns} data={displayedBalances} loading={loading} error={accountsDisplayError} emptyMessage={t('noData')} />
      </DesignPanel>

      {treasuryView === 'branch' && (
        <DesignPanel presentation="register" title={isAr ? 'ملخص خزائن الفرع اليومي' : 'Daily branch treasury summary'} testId="treasury-day-close-reconciliation-panel">
          <div className="text-sm leading-relaxed text-ui-muted">
            {isAr
              ? 'يشمل الملخص حسابات النقدية والبنك التابعة للفرع. حركات الخزنة الرئيسية للمؤسسة تظهر في تبويب الخزنة الرئيسية. صافي اليوم = المبيعات - الآجل - المصروفات - المشتريات. رصيد آخر أحدث يوم يطابق الرصيد الحالي الفعلي لخزنة الفرع، وأي إيداع أو سحب أو تحويل يظهر في حركة الخزنة أدناه.'
              : 'Includes branch cash and bank accounts. Organization-level movements appear under Main Treasury. Day net = sales - credit - expenses - purchases. The latest closing balance matches the live branch treasury balance; deposits, withdrawals and transfers remain visible in Treasury Movements below.'}
          </div>
          <DataTable internalScroll={false} renderDesktopTable={renderPremierDesktopTable} columns={dailyColumns} data={closeDisplayError ? [] : dailyRows} loading={loading} error={closeDisplayError} emptyMessage={t('noData')} />
        </DesignPanel>
      )}

      <DesignPanel presentation="register" title={treasuryView === 'main' ? (isAr ? 'حركة الخزنة الرئيسية' : 'Main Treasury Movements') : (isAr ? 'حركة خزنة الفرع' : 'Branch Treasury Movements')} testId="treasury-transactions-panel">
        <DataTable internalScroll={false} renderDesktopTable={renderPremierDesktopTable} columns={txColumns} data={transactions} loading={txLoading} error={txError} emptyMessage={t('noData')} />
        <DesignPagination loaded={transactions.length} total={txTotal} hasMore={txHasMore} loadingMore={loadingMoreTx} onLoadMore={loadMoreTx} />
      </DesignPanel>
      </RegisterWorkspace>

      <Modal open={modal === 'transfer'} onClose={() => setModal(null)} title={t('transfer')}>
        <div className="space-y-4">
          <Select label={t('fromAccount')} value={form.from_account_id} onChange={(e) => setForm({ ...form, from_account_id: e.target.value })}>
            <option value="">{t('selectAccount')}</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)} — {formatCurrency(a.balance, currency, lang)}</option>)}
          </Select>
          <Select label={t('toAccount')} value={form.to_account_id} onChange={(e) => setForm({ ...form, to_account_id: e.target.value })}>
            <option value="">{t('selectAccount')}</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)} — {formatCurrency(a.balance, currency, lang)}</option>)}
          </Select>
          <Input label={t('amount')} type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
          <Textarea label={t('notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModal(null)}>{t('cancel')}</Button>
            <Button onClick={submit} disabled={saving}><ArrowLeftRight className="w-4 h-4" /> {saving ? t('loading') : t('transfer')}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={modal === 'deposit'} onClose={() => setModal(null)} title={t('deposit')}>
        <div className="space-y-4">
          <Select label={t('accountName')} value={form.account_id} onChange={(e) => setForm({ ...form, account_id: e.target.value })}>
            <option value="">{t('selectAccount')}</option>
            {localAccounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)} — {formatCurrency(a.balance, currency, lang)}</option>)}
          </Select>
          <Input label={t('amount')} type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
          <Textarea label={t('notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModal(null)}>{t('cancel')}</Button>
            <Button onClick={submit} disabled={saving}><PiggyBank className="w-4 h-4" /> {saving ? t('loading') : t('deposit')}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={modal === 'withdrawal'} onClose={() => setModal(null)} title={t('withdrawal')}>
        <div className="space-y-4">
          <Select label={t('accountName')} value={form.account_id} onChange={(e) => setForm({ ...form, account_id: e.target.value })}>
            <option value="">{t('selectAccount')}</option>
            {localAccounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)} — {formatCurrency(a.balance, currency, lang)}</option>)}
          </Select>
          <Input label={t('amount')} type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
          <Textarea label={t('notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModal(null)}>{t('cancel')}</Button>
            <Button variant="warning" onClick={submit} disabled={saving}><HandCoins className="w-4 h-4" /> {saving ? t('loading') : t('withdrawal')}</Button>
          </div>
        </div>
      </Modal>
    </DesignSurface>
  );
}
