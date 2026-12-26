import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { businessDateISO } from '@/lib/businessTime';
import { useMovementActors } from '@/hooks/useMovementActors';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { HandCoins, Phone, User, Building2 } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPanel, DesignPagination } from '@/components/design';
import { StatCard } from '@/components/PageHeader';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Input, Select, Textarea } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { formatCurrency, formatDateTime, formatFinancialCurrency } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useCan } from '@/lib/permissions';
import { useAuth } from '@/context/AuthContext';
import { clearPaymentAttempt, confirmedPaymentResult, paymentAttemptKey, readPaymentAttempt, savePaymentAttempt } from '../paymentAttempt';
import { useSettings } from '@/context/SettingsContext';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';
import { resolvePaymentPartyContext } from '../paymentPartyContext';
import type { ArAgingRow, ApAgingRow, CustomerPayment, SupplierPayment, TreasurySource } from '@/lib/types';

type Tab = 'ar' | 'ap';
type ScopedArAgingRow = ArAgingRow & { branch_id: string };
type ScopedApAgingRow = ApAgingRow & { branch_id: string };

export function PaymentsPage() {
  const { t, lang } = useLanguage();
  const { show } = useToast();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const history = useHistoryAccess();
  const can = useCan();
  const { session } = useAuth();
  const actorId = session?.user.id;
  const { effectiveSettings } = useSettings();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: Tab = searchParams.get('view') === 'ap' ? 'ap' : 'ar';

  function setTab(next: Tab) {
    if (next === tab) return;
    setSearchParams((current) => {
      const updated = new URLSearchParams(current);
      if (next === 'ap') updated.set('view', 'ap');
      else updated.delete('view');
      return updated;
    });
  }
  const [rows, setRows] = useState<ScopedArAgingRow[]>([]);
  const [apRows, setApRows] = useState<ScopedApAgingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [receiptSearch, setReceiptSearch] = useState('');
  const receiptSearchTerm = useDebouncedValue(receiptSearch, 250);
  const effectiveBranchFilter = branchFilter;
  const currency = effectiveSettings(effectiveBranchFilter)?.currency || 'EGP';
  const canUseMainTreasury = can('accounting.treasury.main_cash.pay') || can('accounting.treasury.transfer');
  const { rows: payments, loading: paymentsLoading, error: paymentsError, total: paymentsTotal, hasMore: paymentsHasMore, loadMore: loadMorePayments, loadingMore: loadingMorePayments, refresh: reloadPayments } = usePaginatedRows<CustomerPayment>({
    table: 'customer_payments',
    select: 'id, branch_id, amount, payment_method, reference_number, notes, created_at, customer:customers(name)',
    order: { column: 'created_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    min: history.minIso ? { column: 'created_at', value: history.minIso } : undefined,
    search: { term: receiptSearchTerm, columns: ['reference_number'] },
    pageSize: 100,
    enabled: branchScope.selectedBranchIds.length > 0 && tab === 'ar',
  });
  const { rows: supplierPayments, loading: supplierPaymentsLoading, error: supplierPaymentsError, total: supplierPaymentsTotal, hasMore: supplierPaymentsHasMore, loadMore: loadMoreSupplierPayments, loadingMore: loadingMoreSupplierPayments, refresh: reloadSupplierPayments } = usePaginatedRows<SupplierPayment>({
    table: 'supplier_payments',
    select: 'id, branch_id, amount, payment_method, reference_number, notes, created_at, treasury_account_id, treasury_transaction_id, supplier:suppliers(name), treasury_account:treasury_accounts(account_name,kind,scope)',
    order: { column: 'created_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    min: history.minIso ? { column: 'created_at', value: history.minIso } : undefined,
    search: { term: receiptSearchTerm, columns: ['reference_number'] },
    pageSize: 100,
    enabled: branchScope.selectedBranchIds.length > 0 && tab === 'ap',
  });

  const [collecting, setCollecting] = useState<ScopedArAgingRow | null>(null);
  const [openInvoices, setOpenInvoices] = useState<{ id: string; invoice_number: string; open: number }[]>([]);
  const [saving, setSaving] = useState(false);
  const [, refreshAttempt] = useState(0);
  const attemptKey = actorId && effectiveBranchFilter ? paymentAttemptKey(actorId, effectiveBranchFilter, tab) : null;
  const recoveryPermission = can(tab === 'ar' ? 'sales.payment.receive' : 'procurement.payment.create');
  let pendingAttempt: ReturnType<typeof readPaymentAttempt> = null;
  let recoveryUnavailable = false;
  if (attemptKey && recoveryPermission) {
    try { pendingAttempt = readPaymentAttempt(window.localStorage, attemptKey); }
    catch { recoveryUnavailable = true; }
  }
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === attemptKey) refreshAttempt((v) => v + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [attemptKey]);

  const paymentLock = useRef(false);
  const invoiceRequest = useRef(0);
  const [invoiceScope, setInvoiceScope] = useState('');
  const [form, setForm] = useState({ sale_id: '', amount: '', payment_method: 'cash', notes: '' });

  const [paying, setPaying] = useState<ScopedApAgingRow | null>(null);
  const [openApInvoices, setOpenApInvoices] = useState<{ id: string; invoice_number: string; open: number }[]>([]);
  const [scopedTreasury, setScopedTreasury] = useState<{ branchId: string; rows: TreasurySource[] } | null>(null);
  const treasurySources = scopedTreasury && scopedTreasury.branchId === effectiveBranchFilter ? scopedTreasury.rows : [];
  const [treasuryRevision, refreshTreasury] = useState(0);
  const [apForm, setApForm] = useState({ purchase_id: '', amount: '', treasury_account_id: '', notes: '' });

  const agingRequest = useRef(0);
  const [agingFailed, setAgingFailed] = useState(false);
  const [verifiedAgingScope, setVerifiedAgingScope] = useState<string | null>(null);
  const agingScope = `${tab}:${branchScope.scopeKey}`;
  const [partyPicker, setPartyPicker] = useState<{ branchId: string; kind: Tab } | null>(null);
  const [selectedParty, setSelectedParty] = useState('');
  const [partySearch, setPartySearch] = useState('');
  const canPickParty = can('accounts.view') && recoveryPermission && !branchScope.loading
    && !!effectiveBranchFilter && branchScope.actionBranchId === effectiveBranchFilter
    && branchScope.selectedBranchIds.includes(effectiveBranchFilter);
  const currentAging = !loading && !agingFailed && verifiedAgingScope === agingScope;
  const pickerOpen = !!partyPicker && partyPicker.branchId === effectiveBranchFilter
    && partyPicker.kind === tab && canPickParty;
  useEffect(() => {
    if (partyPicker && !pickerOpen) {
      setPartyPicker(null);
      setSelectedParty('');
      setPartySearch('');
    }
  }, [partyPicker, pickerOpen]);

  useQuickCreateIntent({
    ready: !branchScope.loading && (!branchScope.actionBranchId || branchScope.actionBranchId === effectiveBranchFilter) && !loading,
    allowed: canPickParty,
    clearStateOnConsume: true,
    blocked: !!collecting || !!paying || saving || !!pendingAttempt || recoveryUnavailable || pickerOpen,
    open: () => {
      if (!effectiveBranchFilter) return;
      const party = currentAging ? resolvePaymentPartyContext(location.state, tab, effectiveBranchFilter, tab === 'ar' ? rows : apRows) : '';
      setSelectedParty(party);
      setPartySearch('');
      setPartyPicker({ branchId: effectiveBranchFilter, kind: tab });
    },
  });
  const agingError = agingFailed ? (lang === 'ar' ? 'تعذر تحميل الأرصدة المستحقة' : 'Could not load outstanding balances') : undefined;
  const loadAging = useCallback(async () => {
    const request = ++agingRequest.current;
    setAgingFailed(false);
    setVerifiedAgingScope(null);
    setLoading(true);
    try {
      if (branchScope.selectedBranchIds.length === 0) {
        setRows([]);
        setApRows([]);
        return;
      }
      const asOf = businessDateISO();
      if (tab === 'ar') {
        const results = await Promise.all(branchScope.selectedBranchIds.map(async (branchId) => {
          const { data, error } = await api.accounting.getArAging({ p_branch_id: branchId, p_as_of: asOf });
          if (error || !Array.isArray(data)) throw new Error('Aging unavailable');
          return data.map((row) => ({ ...row, id: row.customer_id, branch_id: branchId }));
        }));
        if (request === agingRequest.current) { setRows(results.flat()); setVerifiedAgingScope(agingScope); }
      } else {
        const results = await Promise.all(branchScope.selectedBranchIds.map(async (branchId) => {
          const { data, error } = await api.accounting.getApAging({ p_branch_id: branchId, p_as_of: asOf });
          if (error || !Array.isArray(data)) throw new Error('Aging unavailable');
          return data.map((row) => ({ ...row, id: row.supplier_id, branch_id: branchId }));
        }));
        if (request === agingRequest.current) { setApRows(results.flat()); setVerifiedAgingScope(agingScope); }
      }
    } catch {
      if (request !== agingRequest.current) return;
      setRows([]);
      setApRows([]);
      setAgingFailed(true);
    } finally {
      if (request === agingRequest.current) setLoading(false);
    }
  }, [branchScope.selectedBranchIds, tab, agingScope]);

  useEffect(() => { void loadAging(); }, [loadAging]);

  useEffect(() => {
    if (!effectiveBranchFilter || tab !== 'ap') {
      setScopedTreasury(null);
      return;
    }
    let current = true;
    void api.accounting.getAccessibleTreasuryAccounts({
      p_branch_id: effectiveBranchFilter,
    }).then(({ data }) => {
      if (current) setScopedTreasury({ branchId: effectiveBranchFilter, rows: (data as TreasurySource[]) || [] });
    }).catch(() => { if (current) setScopedTreasury(null); });
    return () => { current = false; };
  }, [effectiveBranchFilter, tab, treasuryRevision]);

  const filtered = rows.filter((r) => !search || r.name.toLowerCase().includes(search.toLowerCase()) || (r.phone || '').includes(search));
  const filteredAp = apRows.filter((r) => !search || r.name.toLowerCase().includes(search.toLowerCase()) || (r.phone || '').includes(search));

  async function openCollect(row: ScopedArAgingRow) {
    if (!can('sales.payment.receive')) return;
    if (row.branch_id !== effectiveBranchFilter) {
      show(lang === 'ar' ? 'حدد فرع هذا الصف كفرع الإجراء أولاً.' : 'Select this row\'s branch as the action branch first.', 'warning');
      return;
    }
    if (paymentLock.current) return;
    const request = ++invoiceRequest.current;
    setInvoiceScope('');
    setOpenInvoices([]);
    setCollecting(row);
    setForm({ sale_id: '', amount: String(row.open_amount), payment_method: 'cash', notes: '' });
    const { data, error } = await supabase
      .from('sales')
      .select('id, invoice_number, total, paid_amount, refunded_amount')
      .eq('customer_id', row.customer_id)
      .eq('branch_id', effectiveBranchFilter)
      .neq('status', 'returned')
      .order('created_at', { ascending: true });
    const inv = ((data as { id: string; invoice_number: string; total: number; paid_amount: number; refunded_amount: number | null }[]) || [])
      .map((s) => ({ id: s.id, invoice_number: s.invoice_number, open: Number(s.total) - Number(s.paid_amount) - Number(s.refunded_amount || 0) }))
      .filter((s) => s.open > 0);
    if (request !== invoiceRequest.current) return;
    if (error) { show(error.message, 'error'); return; }
    setOpenInvoices(inv);
    setInvoiceScope('ar:' + row.branch_id + ':' + row.customer_id);
  }

  async function openPay(row: ScopedApAgingRow) {
    if (!can('procurement.payment.create')) return;
    if (row.branch_id !== effectiveBranchFilter) {
      show(lang === 'ar' ? 'حدد فرع هذا الصف كفرع الإجراء أولاً.' : 'Select this row\'s branch as the action branch first.', 'warning');
      return;
    }
    if (paymentLock.current) return;
    const request = ++invoiceRequest.current;
    setInvoiceScope('');
    setOpenApInvoices([]);
    setPaying(row);
    const preferredSource =
      treasurySources.find((source) => source.branch_id === effectiveBranchFilter && source.kind === 'branch_cash')
      || treasurySources.find((source) => source.branch_id === effectiveBranchFilter && source.kind === 'bank')
      || treasurySources[0];
    setApForm({
      purchase_id: '',
      amount: String(row.open_amount),
      treasury_account_id: preferredSource?.id || '',
      notes: '',
    });
    const { data, error } = await supabase
      .from('purchases')
      .select('id, invoice_number, total, paid_amount, returned_amount')
      .eq('supplier_id', row.supplier_id)
      .eq('branch_id', effectiveBranchFilter)
      .eq('status', 'completed')
      .order('created_at', { ascending: true });
    const inv = ((data as { id: string; invoice_number: string; total: number; paid_amount: number; returned_amount: number | null }[]) || [])
      .map((s) => ({ id: s.id, invoice_number: s.invoice_number, open: Number(s.total) - Number(s.paid_amount) - Number(s.returned_amount || 0) }))
      .filter((s) => s.open > 0);
    if (request !== invoiceRequest.current) return;
    if (error) { show(error.message, 'error'); return; }
    setOpenApInvoices(inv);
    setInvoiceScope('ap:' + row.branch_id + ':' + row.supplier_id);
  }

  // The chooser only leads to the existing, branch-scoped native form.
  // No amount or party is accepted from a shortcut URL.
  const pickerRows = currentAging && pickerOpen
    ? (tab === 'ar' ? rows : apRows).filter(row =>
        row.branch_id === effectiveBranchFilter && Number(row.open_amount) > 0)
    : [];
  const matchingParties = pickerRows.filter(row =>
    !partySearch || row.name.toLowerCase().includes(partySearch.toLowerCase()) || (row.phone || '').includes(partySearch));
  const chosenParty = matchingParties.find(row => row.id === selectedParty);
  const continueWithParty = () => {
    if (!pickerOpen || !currentAging || !chosenParty || !attemptKey || pendingAttempt || recoveryUnavailable || paymentLock.current || collecting || paying) return;
    setPartyPicker(null);
    if (tab === 'ar') {
      const row = rows.find(row => row.id === chosenParty.id && row.branch_id === effectiveBranchFilter);
      if (row) void openCollect(row);
    } else {
      const row = apRows.find(row => row.id === chosenParty.id && row.branch_id === effectiveBranchFilter);
      if (row) void openPay(row);
    }
  };

  const pendingMessage = lang === 'ar'
    ? 'نتيجة حفظ الدفعة غير مؤكدة. افحص المحاولة قبل تسجيل دفعة جديدة.'
    : 'Payment outcome unconfirmed. Check the attempt before recording another payment.';
  const storageMessage = lang === 'ar'
    ? 'تعذّر الوصول لسجل المحاولات على الجهاز. لم تُرسل دفعة جديدة. راجع مدير النظام.'
    : 'Payment recovery storage is unavailable. No new payment was sent. Contact your administrator.';

  function refreshPaymentRecords(kind: Tab) {
    void loadAging().catch(() => {});
    if (kind === 'ar') reloadPayments();
    else { reloadSupplierPayments(); refreshTreasury((v) => v + 1); }
  }

  async function runPayment(
    kind: Tab, partyId?: string,
    input?: Parameters<typeof api.accounting.guardPayment>[0]['p_input'],
  ) {
    const branchId = effectiveBranchFilter;
    if (!actorId || !branchId || tab !== kind || !attemptKey || paymentLock.current || !recoveryPermission) return;
    paymentLock.current = true;
    setSaving(true);
    try {
      let attempt: ReturnType<typeof readPaymentAttempt>;
      try {
        attempt = readPaymentAttempt(window.localStorage, attemptKey);
        if (input && attempt) { show(pendingMessage, 'warning'); return; }
        if (input && partyId) {
          const next = { operationId: crypto.randomUUID(), partyId };
          if (!savePaymentAttempt(window.localStorage, attemptKey, next)) { show(pendingMessage, 'warning'); return; }
          attempt = next;
          refreshAttempt((v) => v + 1);
        }
      } catch { show(storageMessage, 'error'); return; }

      if (!attempt) return;
      const { data, error } = await api.accounting.guardPayment({
        p_operation_id: attempt.operationId,
        p_actor_id: actorId,
        p_branch_id: branchId,
        p_kind: kind,
        p_party_id: attempt.partyId,
        p_action: input ? 'submit' : 'resolve',
        ...(input ? { p_input: input } : {}),
      });
      const result = confirmedPaymentResult(data, error);
      if (!result) {
        const code = data?.error || error?.code;
        show(code ? pendingMessage + ' (' + code + ')' : pendingMessage, 'warning');
        return;
      }

      try { clearPaymentAttempt(window.localStorage, attemptKey, attempt); }
      catch { /* Server result remains conclusive; the same reference can still be checked. */ }
      refreshAttempt((v) => v + 1);
      if (result.status === 'posted') {
        show(lang === 'ar' ? 'الدفعة مسجلة. رقم السند: ' + result.reference_number : 'Payment recorded. Receipt: ' + result.reference_number, 'success');
        if (kind === 'ar') setCollecting(null);
        else setPaying(null);
        if (input) void logAudit('create', kind === 'ar' ? 'customer_payments' : 'supplier_payments', undefined, {
          [kind === 'ar' ? 'customer_id' : 'supplier_id']: partyId, amount: input.amount,
        });
      } else if (result.status === 'cancelled') {
        show(lang === 'ar'
          ? 'الدفعة لم تُسجّل والمحاولة القديمة أُغلقت. راجع المبلغ قبل المحاولة من جديد.'
          : 'Payment was not posted and the old attempt is closed. Review the amount before trying again.', 'warning');
      } else {
        const mainTreasuryDenied = result.error === 'MAIN_TREASURY_PAYMENT_PERMISSION_REQUIRED';
        show(lang === 'ar'
          ? mainTreasuryDenied
            ? 'لم تُسجّل الدفعة. لا تملك صلاحية السداد من الخزنة الرئيسية. اختر مصدرًا مسموحًا.'
            : 'لم تُسجّل الدفعة (' + result.error + '). راجع المبلغ والفاتورة أو اطلب من المدير مراجعة السبب.'
          : 'Payment was not posted (' + result.error + '). Review the amount and invoice or ask your manager.', 'error');
      }
      refreshPaymentRecords(kind);
    } catch {
      show(pendingMessage, 'warning');
    } finally {
      paymentLock.current = false;
      setSaving(false);
    }
  }

  const collect = async () => {
    if (!collecting || tab !== 'ar' || collecting.branch_id !== effectiveBranchFilter || invoiceScope !== 'ar:' + collecting.branch_id + ':' + collecting.customer_id) return;
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) { show(t('required'), 'error'); return; }
    await runPayment('ar', collecting.customer_id, { amount, method: form.payment_method, invoice_id: form.sale_id || null, notes: form.notes || null });
  };

  const paySupplier = async () => {
    if (!paying || tab !== 'ap' || paying.branch_id !== effectiveBranchFilter || invoiceScope !== 'ap:' + paying.branch_id + ':' + paying.supplier_id) return;
    const amount = Number(apForm.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !treasurySources.some((source) => source.id === apForm.treasury_account_id)) { show(t('required'), 'error'); return; }
    await runPayment('ap', paying.supplier_id, { amount, account_id: apForm.treasury_account_id, invoice_id: apForm.purchase_id || null, notes: apForm.notes || null });
  };

  const recoveryBanner = !pendingAttempt ? null : (
    <div role="status" className="rounded-lg border border-ui-warning/40 bg-ui-warning-soft p-3 text-sm text-ui-text space-y-2">
      <p>{saving ? (lang === 'ar' ? 'جاري انتظار نتيجة المحاولة…' : 'Waiting for attempt outcome…') : pendingMessage}</p>
      <p className="break-all font-mono text-xs">{pendingAttempt.operationId}</p>
      <Button variant="secondary" busy={saving} busyLabel={lang === 'ar' ? 'جارٍ التحقق…' : 'Checking…'} disabled={saving} onClick={() => void runPayment(tab)}>
        {lang === 'ar' ? 'تحقّق وأغلق المحاولة لو لم تُسجّل' : 'Check and close attempt if not posted'}
      </Button>
    </div>
  );

  // Aging amounts are authoritative only when actually received.
  // Distinguish verified zero from unavailable, without altering sums or posting.
  const formatAgingAmount = (amount: number | null | undefined) =>
    amount == null || !Number.isFinite(Number(amount)) ? '—' : formatFinancialCurrency(Number(amount), currency, lang);
  const formatAgingTotal = (amount: number) => loading || agingFailed || verifiedAgingScope !== agingScope ? '—' : formatAgingAmount(amount);

  const columns: Column<ScopedArAgingRow>[] = [
    { key: 'name', header: t('customer'), render: (r) => <span className="font-medium text-ui-text">{r.name}</span> },
    { key: 'phone', header: t('phone'), render: (r) => r.phone || '-' },
    { key: 'open_amount', header: t('openBalance'), render: (r) => <span className="font-semibold text-ui-danger">{formatAgingAmount(r.open_amount)}</span> },
    { key: 'bucket_0_30', header: t('days30'), render: (r) => formatAgingAmount(r.bucket_0_30) },
    { key: 'bucket_31_60', header: t('days60'), render: (r) => formatAgingAmount(r.bucket_31_60) },
    { key: 'bucket_61_90', header: t('days90'), render: (r) => formatAgingAmount(r.bucket_61_90) },
    { key: 'bucket_90_plus', header: t('days90Plus'), render: (r) => <span className={r.bucket_90_plus > 0 ? 'text-ui-danger font-semibold' : ''}>{formatAgingAmount(r.bucket_90_plus)}</span> },
    { key: 'actions', header: t('actions'), render: (r) => can('sales.payment.receive') ? <Button size="sm" onClick={() => openCollect(r)}><HandCoins className="w-4 h-4" /> {t('collect')}</Button> : null },
  ];

  const apColumns: Column<ScopedApAgingRow>[] = [
    { key: 'name', header: t('supplier'), render: (r) => <span className="font-medium text-ui-text">{r.name}</span> },
    { key: 'phone', header: t('phone'), render: (r) => r.phone || '-' },
    { key: 'open_amount', header: t('openBalance'), render: (r) => <span className="font-semibold text-ui-danger">{formatAgingAmount(r.open_amount)}</span> },
    { key: 'bucket_0_30', header: t('days30'), render: (r) => formatAgingAmount(r.bucket_0_30) },
    { key: 'bucket_31_60', header: t('days60'), render: (r) => formatAgingAmount(r.bucket_31_60) },
    { key: 'bucket_61_90', header: t('days90'), render: (r) => formatAgingAmount(r.bucket_61_90) },
    { key: 'bucket_90_plus', header: t('days90Plus'), render: (r) => <span className={r.bucket_90_plus > 0 ? 'text-ui-danger font-semibold' : ''}>{formatAgingAmount(r.bucket_90_plus)}</span> },
    { key: 'actions', header: t('actions'), render: (r) => can('procurement.payment.create') ? <Button size="sm" onClick={() => openPay(r)}><HandCoins className="w-4 h-4" /> {t('paySupplier')}</Button> : null },
  ];

  const customerActors = useMovementActors('customer_payments', payments);
  const paymentColumns: Column<CustomerPayment>[] = [
    customerActors.column('created_by', lang === 'ar' ? 'منفّذ التحصيل' : 'Collected by', lang === 'ar'),
    { key: 'created_at', header: t('date'), render: (p) => formatDateTime(p.created_at, lang) },
    { key: 'customer', header: t('customer'), render: (p) => p.customer?.name || '-' },
    { key: 'reference_number', header: t('entryNumber'), render: (p) => <span className="font-mono text-xs">{p.reference_number}</span> },
    { key: 'payment_method', header: t('paymentMethod'), render: (p) => ({ cash: t('cash'), card: t('card'), transfer: t('transfer'), credit: t('credit') })[p.payment_method] || p.payment_method },
    { key: 'amount', header: t('amount'), render: (p) => <span className="font-semibold text-ui-success dark:text-ui-success">{formatCurrency(p.amount, currency, lang)}</span> },
  ];

  const supplierActors = useMovementActors('supplier_payments', supplierPayments);
  const supplierPaymentColumns: Column<SupplierPayment>[] = [
    supplierActors.column('created_by', lang === 'ar' ? 'منفّذ السداد' : 'Paid by', lang === 'ar'),
    { key: 'created_at', header: t('date'), render: (p) => formatDateTime(p.created_at, lang) },
    { key: 'supplier', header: t('supplier'), render: (p) => p.supplier?.name || '-' },
    { key: 'reference_number', header: t('entryNumber'), render: (p) => <span className="font-mono text-xs">{p.reference_number}</span> },
    { key: 'payment_method', header: t('paymentMethod'), render: (p) => ({ cash: t('cash'), card: t('card'), transfer: t('transfer'), credit: t('credit') })[p.payment_method] || p.payment_method },
    { key: 'source', header: lang === 'ar' ? 'مصدر السداد' : 'Payment source', render: (p) => p.treasury_account
      ? `${p.treasury_account.account_name} · ${p.treasury_account.scope === 'organization' ? (lang === 'ar' ? 'نطاق المؤسسة' : 'Organization') : (lang === 'ar' ? 'نطاق الفرع' : 'Branch')} · ${p.treasury_account.kind || '-'}`
      : (lang === 'ar' ? 'المصدر غير ظاهر/غير مرتبط' : 'Source unavailable/unlinked') },
    { key: 'amount', header: t('amount'), render: (p) => <span className="font-semibold text-ui-success dark:text-ui-success">{formatCurrency(p.amount, currency, lang)}</span> },
  ];

  return (
    <DesignSurface testId="payments-page">
      <DesignPageHeader title={t('receivePayment')} subtitle={t(tab === 'ap' ? 'supplierPayments' : 'customerPayments')} />

      {!collecting && !paying && recoveryBanner}
      {recoveryUnavailable && <p role="alert">{storageMessage}</p>}
      <div className="flex gap-2 mb-6">
        <button type="button" aria-pressed={tab === 'ar'} onClick={() => setTab('ar')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-colors ${tab === 'ar' ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-surface text-ui-muted hover:bg-ui-page-alt'}`}>
          <User className="w-4 h-4" /> {t('customerPayments')}
        </button>
        <button type="button" aria-pressed={tab === 'ap'} onClick={() => setTab('ap')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-colors ${tab === 'ap' ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-surface text-ui-muted hover:bg-ui-page-alt'}`}>
          <Building2 className="w-4 h-4" /> {t('supplierPayments')}
        </button>
      </div>

      {tab === 'ar' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <StatCard title={t('openBalance')} value={formatAgingTotal(rows.reduce((s, r) => s + Number(r.open_amount), 0))} icon={<HandCoins className="w-5 h-5" />} color="red" />
          <StatCard title={t('days30')} value={formatAgingTotal(rows.reduce((s, r) => s + Number(r.bucket_0_30), 0))} icon={<HandCoins className="w-5 h-5" />} color="amber" />
          <StatCard title={t('days90')} value={formatAgingTotal(rows.reduce((s, r) => s + Number(r.bucket_61_90), 0))} icon={<HandCoins className="w-5 h-5" />} color="blue" />
          <StatCard title={t('days90Plus')} value={formatAgingTotal(rows.reduce((s, r) => s + Number(r.bucket_90_plus), 0))} icon={<HandCoins className="w-5 h-5" />} color="purple" />
        </div>
      )}

      {tab === 'ap' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <StatCard title={t('apTotal')} value={formatAgingTotal(apRows.reduce((s, r) => s + Number(r.open_amount), 0))} icon={<Building2 className="w-5 h-5" />} color="red" />
          <StatCard title={t('days30')} value={formatAgingTotal(apRows.reduce((s, r) => s + Number(r.bucket_0_30), 0))} icon={<Building2 className="w-5 h-5" />} color="amber" />
          <StatCard title={t('days90')} value={formatAgingTotal(apRows.reduce((s, r) => s + Number(r.bucket_61_90), 0))} icon={<Building2 className="w-5 h-5" />} color="blue" />
          <StatCard title={t('days90Plus')} value={formatAgingTotal(apRows.reduce((s, r) => s + Number(r.bucket_90_plus), 0))} icon={<Building2 className="w-5 h-5" />} color="purple" />
        </div>
      )}

      <div data-testid="payments-search-panel" className="mb-4 space-y-1">
        <p className="text-xs font-bold text-ui-muted">{lang === 'ar' ? 'بحث الأرصدة المستحقة بالاسم أو الهاتف' : 'Search outstanding balances by name or phone'}</p>
        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
          <DesignSearch value={search} onChange={setSearch} className="flex-1 w-full" label={t('search')} placeholder={t('search')} testId="payments-search" />
        </div>
      </div>

      {tab === 'ar' ? (
        <>
          <DesignPanel title={t('arAging')} testId="payments-ar-aging-panel">
            <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} error={agingError} emptyMessage={t('noData')} />
          </DesignPanel>

          <DesignPanel title={t('customerPayments')} testId="payments-ar-table-panel">
            <div className="mb-3 space-y-1">
              <DesignSearch value={receiptSearch} onChange={setReceiptSearch}
                label={lang === 'ar' ? 'بحث برقم السند' : 'Search by receipt number'}
                placeholder={lang === 'ar' ? 'رقم السند في كل السجلات المسموح بها' : 'Receipt number across authorized records'}
                testId="payments-receipt-search" />
              <p className="text-xs text-ui-muted">{lang === 'ar' ? 'يبحث في سجل السندات للفروع والفترة المسموح بها، وليس الأرصدة أعلاه.' : 'Searches authorized receipt records within branch and history scope, not the balances above.'}</p>
            </div>
            <DataTable renderDesktopTable={renderPremierDesktopTable} columns={paymentColumns} data={payments} loading={paymentsLoading} error={paymentsError} emptyMessage={t('noData')} />
            <DesignPagination loaded={payments.length} total={paymentsTotal} hasMore={paymentsHasMore} loadingMore={loadingMorePayments} onLoadMore={loadMorePayments} />
          </DesignPanel>
        </>
      ) : (
        <>
          <DesignPanel title={t('apAging')} testId="payments-ap-aging-panel">
            <DataTable renderDesktopTable={renderPremierDesktopTable} columns={apColumns} data={filteredAp} loading={loading} error={agingError} emptyMessage={t('noData')} />
          </DesignPanel>

          <DesignPanel title={t('supplierPayments')} testId="payments-ap-table-panel">
            <div className="mb-3 space-y-1">
              <DesignSearch value={receiptSearch} onChange={setReceiptSearch}
                label={lang === 'ar' ? 'بحث برقم السند' : 'Search by receipt number'}
                placeholder={lang === 'ar' ? 'رقم السند في كل السجلات المسموح بها' : 'Receipt number across authorized records'}
                testId="payments-receipt-search" />
              <p className="text-xs text-ui-muted">{lang === 'ar' ? 'يبحث في سجل السندات للفروع والفترة المسموح بها، وليس الأرصدة أعلاه.' : 'Searches authorized receipt records within branch and history scope, not the balances above.'}</p>
            </div>
            <DataTable renderDesktopTable={renderPremierDesktopTable} columns={supplierPaymentColumns} data={supplierPayments} loading={supplierPaymentsLoading} error={supplierPaymentsError} emptyMessage={t('noData')} />
            <DesignPagination loaded={supplierPayments.length} total={supplierPaymentsTotal} hasMore={supplierPaymentsHasMore} loadingMore={loadingMoreSupplierPayments} onLoadMore={loadMoreSupplierPayments} />
          </DesignPanel>
        </>
      )}

      <Modal open={pickerOpen} onClose={() => setPartyPicker(null)}
        title={tab === 'ar' ? (lang === 'ar' ? 'تحصيل عميل' : 'Collect customer payment') : (lang === 'ar' ? 'سداد مورد' : 'Pay supplier')}>
        <div className="space-y-4">
          <p className="text-sm text-ui-muted">{lang === 'ar' ? 'فرع التسجيل:' : 'Posting branch:'} {branchScope.branches?.find(branch => branch.id === effectiveBranchFilter)?.name || effectiveBranchFilter}</p>
          {!currentAging ? (
            <p role="status" className="text-sm text-ui-muted">{agingFailed ? agingError : t('loading')}</p>
          ) : (
            <>
              <DesignSearch value={partySearch} onChange={value => { setPartySearch(value); setSelectedParty(''); }}
                label={lang === 'ar' ? 'بحث العميل أو المورد' : 'Search customer or supplier'}
                placeholder={t('search')} testId="payment-party-search" />
              <Select label={tab === 'ar' ? t('customer') : t('supplier')} value={selectedParty}
                onChange={event => setSelectedParty(event.target.value)}>
                <option value="">{lang === 'ar' ? 'اختر الاسم أولاً' : 'Select a party first'}</option>
                {matchingParties.map(row => <option key={row.id} value={row.id}>{row.name} · {formatAgingAmount(row.open_amount)}</option>)}
              </Select>
              {matchingParties.length === 0 && <p className="text-sm text-ui-muted">{lang === 'ar' ? 'لا توجد أرصدة مستحقة مطابقة في هذا الفرع.' : 'No matching outstanding balances in this branch.'}</p>}
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setPartyPicker(null)}>{t('cancel')}</Button>
            <Button onClick={continueWithParty} disabled={!chosenParty || !currentAging || !attemptKey || !!pendingAttempt || recoveryUnavailable || saving}>
              {lang === 'ar' ? 'متابعة' : 'Continue'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={!!collecting} onClose={() => setCollecting(null)} title={collecting ? `${t('collect')} - ${collecting.name}` : ''}>
        {collecting && (
          <div className="space-y-4">
            {recoveryBanner}
            <p className="text-sm text-ui-muted">{lang === 'ar' ? 'فرع التسجيل:' : 'Posting branch:'} {branchScope.branches?.find(branch => branch.id === collecting.branch_id)?.name || collecting.branch_id}</p>
            <div className="flex items-center gap-3 p-3 rounded-xl bg-ui-page-alt dark:bg-navy-800/60">
              <div className="w-10 h-10 rounded-full bg-brand-100 dark:bg-brand-900/30 text-brand-600 dark:text-brand-400 flex items-center justify-center"><User className="w-5 h-5" /></div>
              <div>
                <p className="font-semibold text-ui-text">{collecting.name}</p>
                <p className="text-xs text-ui-subtle flex items-center gap-1"><Phone className="w-3 h-3" /> {collecting.phone || '-'}</p>
              </div>
              <div className="ms-auto text-end">
                <p className="text-xs text-ui-subtle">{t('openBalance')}</p>
                <p className="font-bold text-ui-danger">{formatCurrency(collecting.open_amount, currency, lang)}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Input label={t('amount')} type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
              <Select label={t('paymentMethod')} value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value })}>
                <option value="cash">{t('cash')}</option>
                <option value="card">{t('card')}</option>
                <option value="transfer">{t('transfer')}</option>
              </Select>
            </div>
            {openInvoices.length > 0 && (
              <Select label={t('invoice')} value={form.sale_id} onChange={(e) => setForm({ ...form, sale_id: e.target.value })}>
                <option value="">{t('allInvoices')}</option>
                {openInvoices.map((s) => <option key={s.id} value={s.id}>{s.invoice_number} - {formatCurrency(s.open, currency, lang)}</option>)}
              </Select>
            )}
            <Textarea label={t('paymentNotes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCollecting(null)}>{t('cancel')}</Button>
              <Button onClick={collect} busy={saving} busyLabel={t('loading')} disabled={saving || !!pendingAttempt || recoveryUnavailable || !attemptKey || !collecting || collecting.branch_id !== effectiveBranchFilter || invoiceScope !== 'ar:' + collecting.branch_id + ':' + collecting.customer_id}><HandCoins className="w-4 h-4" /> {t('collect')}</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!paying} onClose={() => setPaying(null)} title={paying ? `${t('paySupplier')} - ${paying.name}` : ''}>
        {paying && (
          <div className="space-y-4">
            {recoveryBanner}
            <p className="text-sm text-ui-muted">{lang === 'ar' ? 'فرع التسجيل:' : 'Posting branch:'} {branchScope.branches?.find(branch => branch.id === paying.branch_id)?.name || paying.branch_id}</p>
            <div className="flex items-center gap-3 p-3 rounded-xl bg-ui-page-alt dark:bg-navy-800/60">
              <div className="w-10 h-10 rounded-full bg-brand-100 dark:bg-brand-900/30 text-brand-600 dark:text-brand-400 flex items-center justify-center"><Building2 className="w-5 h-5" /></div>
              <div>
                <p className="font-semibold text-ui-text">{paying.name}</p>
                <p className="text-xs text-ui-subtle flex items-center gap-1"><Phone className="w-3 h-3" /> {paying.phone || '-'}</p>
              </div>
              <div className="ms-auto text-end">
                <p className="text-xs text-ui-subtle">{t('openBalance')}</p>
                <p className="font-bold text-ui-danger">{formatCurrency(paying.open_amount, currency, lang)}</p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input label={t('amount')} type="number" value={apForm.amount} onChange={(e) => setApForm({ ...apForm, amount: e.target.value })} required />
              <Select
                label={lang === 'ar' ? 'مصدر السداد' : 'Payment source'}
                value={apForm.treasury_account_id}
                onChange={(e) => setApForm({ ...apForm, treasury_account_id: e.target.value })}
              >
                <option value="">{t('selectAccount')}</option>
                {treasurySources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.kind === 'main_cash'
                      ? (lang === 'ar' ? 'الخزنة الرئيسية' : 'Main Treasury')
                      : `${source.branch_name} - ${source.account_name}`}
                    {' · '}
                    {source.kind}
                    {' · '}
                    {source.scope === 'organization' ? (lang === 'ar' ? 'مؤسسة' : 'Organization') : (lang === 'ar' ? 'فرع' : 'Branch')}
                    {' · '}
                    {formatCurrency(source.balance, currency, lang)}
                  </option>
                ))}
              </Select>
            </div>
            {!canUseMainTreasury && (
              <div className="rounded-lg border border-ui-warning/40 bg-ui-warning-soft p-3 text-sm text-ui-text">
                {lang === 'ar'
                  ? 'الخزنة الرئيسية غير متاحة لهذا المستخدم لأن صلاحية «السداد من الخزنة الرئيسية» غير ممنوحة. هذا لا يمنع السداد من مصادر أخرى المسموح بها.'
                  : 'Main Treasury is unavailable because “Pay from Main Treasury” is not granted. Other authorized funding sources remain available.'}
              </div>
            )}
            {apForm.treasury_account_id && (() => {
              const selected = treasurySources.find((source) => source.id === apForm.treasury_account_id);
              if (!selected) return null;
              return (
                <div className="rounded-lg border border-ui-border bg-ui-page-alt p-3 text-xs text-ui-text grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div><span className="text-ui-muted">{lang === 'ar' ? 'الحساب' : 'Account'}:</span> {selected.account_name}</div>
                  <div><span className="text-ui-muted">{lang === 'ar' ? 'الكود' : 'Code'}:</span> {selected.code || '-'}</div>
                  <div><span className="text-ui-muted">{lang === 'ar' ? 'النوع' : 'Kind'}:</span> {selected.kind}</div>
                  <div><span className="text-ui-muted">{lang === 'ar' ? 'النطاق' : 'Scope'}:</span> {selected.scope === 'organization' ? (lang === 'ar' ? 'المؤسسة' : 'Organization') : (lang === 'ar' ? 'الفرع' : 'Branch')}</div>
                  <div><span className="text-ui-muted">{lang === 'ar' ? 'الفرع المالك للحساب' : 'Owning branch'}:</span> {selected.branch_name || '-'}</div>
                  <div><span className="text-ui-muted">{lang === 'ar' ? 'الرصيد الحالي' : 'Current balance'}:</span> {formatCurrency(selected.balance, currency, lang)}</div>
                </div>
              );
            })()}
            {openApInvoices.length > 0 && (
              <Select label={t('invoice')} value={apForm.purchase_id} onChange={(e) => setApForm({ ...apForm, purchase_id: e.target.value })}>
                <option value="">{t('allInvoices')}</option>
                {openApInvoices.map((s) => <option key={s.id} value={s.id}>{s.invoice_number} - {formatCurrency(s.open, currency, lang)}</option>)}
              </Select>
            )}
            <Textarea label={t('paymentNotes')} value={apForm.notes} onChange={(e) => setApForm({ ...apForm, notes: e.target.value })} rows={2} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPaying(null)}>{t('cancel')}</Button>
              <Button onClick={paySupplier} busy={saving} busyLabel={t('loading')} disabled={saving || !!pendingAttempt || recoveryUnavailable || !attemptKey || !paying || paying.branch_id !== effectiveBranchFilter || invoiceScope !== 'ap:' + paying.branch_id + ':' + paying.supplier_id}><HandCoins className="w-4 h-4" /> {t('paySupplier')}</Button>
            </div>
          </div>
        )}
      </Modal>
    </DesignSurface>
  );
}
