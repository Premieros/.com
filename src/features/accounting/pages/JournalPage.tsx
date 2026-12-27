import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useMovementActors } from '@/hooks/useMovementActors';
import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { Eye, Scale, Plus, Trash2, RotateCcw, Maximize2, Minimize2 } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPanel } from '@/components/design';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { StatCard } from '@/components/PageHeader';
import { DataTable, type Column } from '@/components/DataTable';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { Button } from '@/components/Button';
import { formatCurrency, formatDateTime } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useSettings } from '@/context/SettingsContext';
import type { JournalDto, ChartOfAccount } from '@/lib/types';

type ScopedJournalDto = JournalDto & { branch_id: string };

interface ManualLine {
  account_id: string;
  debit: string;
  credit: string;
  note: string;
}

const REF_TYPE_KEYS: Record<string, string> = {
  opening: 'entryOpening',
  purchase: 'entryPurchase',
  sale: 'entrySale',
  refund: 'entryRefund',
  production: 'entryProduction',
  waste: 'entryWaste',
  transfer: 'entryTransfer',
  adjustment: 'entryAdjustment',
  payment: 'receivePayment',
  manual: 'entryManual',
  supplier_payment: 'entrySupplierPayment',
  purchase_return: 'entryPurchaseReturn',
  treasury_deposit: 'entryTreasuryDeposit',
  treasury_withdrawal: 'entryTreasuryWithdrawal',
  expense: 'entryExpense',
  general: 'journal',
};

type DraftStatus = 'draft' | 'pending' | null;

// A journal screen is a scoped workspace: changing actor, selected branches,
// action branch or an enabling permission retires its reads and forms. The
// outer owner reports any explicitly invalidated unsaved/pending draft.
export function JournalPage() {
  const { user } = useAuth();
  const { lang, t } = useLanguage();
  const { show } = useToast();
  const branchScope = useBranchScope();
  const can = useCan();
  const history = useHistoryAccess();
  const canView = can('accounts.view');
  const actionBranch = !branchScope.loading && branchScope.actionBranchId &&
    branchScope.selectedBranchIds.includes(branchScope.actionBranchId) ? branchScope.actionBranchId : null;
  const scopeKey = JSON.stringify([user?.id ?? null, canView, branchScope.loading, branchScope.scopeKey,
    actionBranch, can('accounting.journal.post'), can('accounting.reconciliation.manage'), history.unlimited]);
  const draftStatuses = useRef(new Map<string, DraftStatus>());
  const previousScope = useRef(scopeKey);
  const reportDraft = useCallback((key: string, status: DraftStatus) => {
    draftStatuses.current.set(key, status);
  }, []);
  useLayoutEffect(() => {
    if (previousScope.current === scopeKey) return;
    const retired = previousScope.current;
    const status = draftStatuses.current.get(retired);
    draftStatuses.current.delete(retired);
    previousScope.current = scopeKey;
    if (status === 'draft') show(lang === 'ar'
      ? 'تغير الفرع أو الصلاحيات. تم إغلاق مسودة القيد دون ترحيل؛ افتح قيدًا جديدًا في الفرع المطلوب.'
      : 'Branch or access changed. The journal draft was closed without posting; open a new draft in the required branch.', 'warning');
    if (status === 'pending') show(lang === 'ar'
      ? 'تغير الفرع أو الصلاحيات أثناء تنفيذ قيد. تحقق من نتيجة العملية في الفرع الأصلي قبل تكرارها.'
      : 'Branch or access changed during a journal operation. Verify the result in the original branch before retrying.', 'warning');
  }, [scopeKey, lang, show]);
  if (!user?.id || !canView || branchScope.loading) return <DesignSurface testId="journal-page">
    <p role="status">{branchScope.loading ? t('loading') : (lang === 'ar' ? 'لا تتوفر صلاحية عرض القيود.' : 'Journal viewing is not permitted.')}</p>
  </DesignSurface>;
  return <ScopedJournalPage key={scopeKey} scopeKey={scopeKey} branchScope={branchScope}
    effectiveBranchFilter={actionBranch} can={can} history={history} reportDraft={reportDraft}
    actorLabel={user.full_name || user.username || user.id} />;
}

function ScopedJournalPage({ scopeKey, branchScope, effectiveBranchFilter, can, history, reportDraft, actorLabel }: {
  scopeKey: string;
  branchScope: ReturnType<typeof useBranchScope>;
  effectiveBranchFilter: string | null;
  can: ReturnType<typeof useCan>;
  history: ReturnType<typeof useHistoryAccess>;
  reportDraft: (key: string, status: DraftStatus) => void;
  actorLabel: string;
}) {
  const { t, lang } = useLanguage();
  const { show } = useToast();
  const { effectiveSettings } = useSettings();
  const mounted = useRef(false);
  const listRequest = useRef(0);
  const viewRequest = useRef(0);
  const retireWorkspace = useCallback(() => {
    mounted.current = false;
    ++listRequest.current;
    ++viewRequest.current;
  }, []);
  useLayoutEffect(() => {
    mounted.current = true;
    return retireWorkspace;
  }, [retireWorkspace]);
  const [items, setItems] = useState<ScopedJournalDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Keep the application shell visible on entry; fullscreen is opt-in.
  const [tableExpanded, setTableExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [refType, setRefType] = useState('');
  const [viewing, setViewing] = useState<ScopedJournalDto | null>(null);
  const [viewStatus, setViewStatus] = useState<'POSTED' | 'REVERSED' | 'OTHER' | null>(null);
  const [viewStatusLoading, setViewStatusLoading] = useState(false);
  const reversalTarget = useRef<string | null>(null);
  const reversalInFlight = useRef(false);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const currency = effectiveSettings(effectiveBranchFilter)?.currency || 'EGP';
  const isAr = lang === 'ar';

  const [manualOpen, setManualOpen] = useState(false);
  const [accounts, setAccounts] = useState<ChartOfAccount[]>([]);
  const [accountsReady, setAccountsReady] = useState(false);
  const canPost = can('accounting.journal.post');
  const manualInFlight = useRef(false);
  const [manualDesc, setManualDesc] = useState('');
  const [manualLines, setManualLines] = useState<ManualLine[]>([]);
  const [saving, setSaving] = useState(false);
  useLayoutEffect(() => {
    const hasDraft = manualOpen && (manualDesc.trim() !== '' || manualLines.some(line => !!(line.account_id || line.debit || line.credit || line.note)));
    reportDraft(scopeKey, saving || reversing ? 'pending' : hasDraft || (reverseOpen && reverseReason.trim()) ? 'draft' : null);
  }, [manualOpen, manualDesc, manualLines, saving, reversing, reverseOpen, reverseReason, reportDraft, scopeKey]);
  const branchName = (id: string | null) => branchScope.branches?.find(branch => branch.id === id)?.name || id || '—';

  const load = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++listRequest.current;
    setLoading(true); setLoadError(false);
    try {
      if (branchScope.selectedBranchIds.length > 0) {
        const allowed = history.clampRange(from, to);
        if (allowed.from !== from) setFrom(allowed.from);
        if (allowed.to !== to) setTo(allowed.to);
        const results = await Promise.all(branchScope.selectedBranchIds.map(async (branchId) => {
          const { data, error } = await api.accounting.getJournals({
            p_branch_id: branchId,
            p_from_date: allowed.from || null,
            p_to_date: allowed.to || null,
            p_reference_type: refType || null,
            p_search: search || null,
          });
          if (error || !Array.isArray(data)) throw error || new Error('JOURNAL_READ_FAILED');
          return (data as JournalDto[]).map((row) => ({ ...row, branch_id: branchId }));
        }));
        if (mounted.current && request === listRequest.current) setItems(results.flat().sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date))));
      } else if (mounted.current && request === listRequest.current) {
        setItems([]);
      }
    } catch {
      if (mounted.current && request === listRequest.current) setLoadError(true);
    } finally {
      if (mounted.current && request === listRequest.current) setLoading(false);
    }
  }, [branchScope.selectedBranchIds, from, to, refType, search, history]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!effectiveBranchFilter || !canPost) return;
    let alive = true;
    setAccountsReady(false);
    void (async () => {
      try {
        const { data, error } = await supabase.from('chart_of_accounts').select('id, code, name, name_en').eq('branch_id', effectiveBranchFilter).eq('is_active', true).order('code');
        if (!alive || !mounted.current) return;
        setAccounts(error || !Array.isArray(data) ? [] : data as ChartOfAccount[]);
        setAccountsReady(!error && Array.isArray(data));
      } catch { if (alive && mounted.current) setAccountsReady(false); }
    })();
    return () => { alive = false; };
  }, [effectiveBranchFilter, canPost]);

  useEffect(() => {
    if (manualOpen && manualLines.length === 0) {
      setManualLines([{ account_id: '', debit: '', credit: '', note: '' }]);
    }
  }, [manualOpen, manualLines.length]);

  const closeJournal = () => {
    if (reversalInFlight.current) return;
    ++viewRequest.current;
    reversalTarget.current = null;
    setReverseOpen(false);
    setViewing(null);
    setViewStatus(null);
    setViewStatusLoading(false);
  };

  const openJournal = async (entry: ScopedJournalDto) => {
    if (!mounted.current || reversalInFlight.current || !branchScope.selectedBranchIds.includes(entry.branch_id)) return;
    const request = ++viewRequest.current;
    reversalTarget.current = null;
    setReverseOpen(false);
    setViewing(entry);
    setViewStatus(null);
    setViewStatusLoading(true);
    try {
      const { data, error } = await supabase.from('journal_entries')
        .select('posting_status, reversal_of')
        .eq('id', entry.id)
        .eq('branch_id', entry.branch_id)
        .maybeSingle();
      if (request !== viewRequest.current) return;
      if (!mounted.current) return;
      // Never offer a reversal when the status cannot be verified.
      if (error || !data) {
        setViewStatus(null);
      } else {
        const status = data.posting_status === 'POSTED' && !data.reversal_of
          ? 'POSTED' : data.posting_status === 'REVERSED' || data.reversal_of
            ? 'REVERSED' : 'OTHER';
        setViewStatus(status);
      }
      setViewStatusLoading(false);
    } catch {
      if (mounted.current && request === viewRequest.current) { setViewStatus(null); setViewStatusLoading(false); }
    }
  };

  const submitReversal = async () => {
    if (!mounted.current || !viewing || !branchScope.selectedBranchIds.includes(viewing.branch_id) || !can('accounting.reconciliation.manage') || viewStatus !== 'POSTED' || reversing || reversalInFlight.current || reversalTarget.current !== viewing.id || viewing.reference_type === 'journal_reversal') return;
    const reason = reverseReason.trim();
    if (reason.length < 3) {
      show(isAr ? 'يجب كتابة سبب للعكس (3 أحرف على الأقل)' : 'Enter a reversal reason (at least 3 characters)', 'error');
      return;
    }
    reversalInFlight.current = true;
    setReversing(true);
    try {
      const { data, error } = await api.accounting.reverseJournalEntry({
        p_entry_id: viewing.id,
        p_reason: reason,
      });
      if (!mounted.current) return;
      if (error) { show(error.message, 'error'); return; }
      if (!data?.success) { show(data?.detail || data?.error || t('error'), 'error'); return; }
      show(data.already_reversed
        ? (isAr ? 'تم عكس القيد مسبقًا' : 'Entry was already reversed')
        : (isAr ? 'تم إنشاء قيد عكسي بنجاح' : 'Reversal entry posted successfully'), 'success');
      ++viewRequest.current;
      reversalTarget.current = null;
      setReverseOpen(false);
      setReverseReason('');
      setViewing(null);
      setViewStatus(null);
      await load();
    } catch (failure) {
      if (mounted.current) show(failure instanceof Error ? failure.message : t('error'), 'error');
    } finally {
      reversalInFlight.current = false;
      if (mounted.current) setReversing(false);
    }
  };

  const refLabel = (type: string) => {
    const key = REF_TYPE_KEYS[type];
    if (!key) return type;
    return t(key as never);
  };

  const actors = useMovementActors('journal_entries', items);
  const columns: Column<ScopedJournalDto>[] = [
    actors.column('created_by', lang === 'ar' ? 'منفّذ القيد' : 'Posted by', lang === 'ar'),
    { key: 'entry_number', header: t('entryNumber'), render: (e) => <span className="font-mono font-semibold text-ui-text">{e.entry_number}</span> },
    { key: 'entry_date', header: t('date'), render: (e) => formatDateTime(e.entry_date, lang) },
    { key: 'reference_type', header: t('referenceType'), render: (e) => (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-brand-100 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300">{refLabel(e.reference_type)}</span>
    ) },
    { key: 'reference_number', header: t('invoice'), render: (e) => e.reference_number || '-' },
    { key: 'description', header: t('description'), render: (e) => e.description || '-' },
    { key: 'balance', header: t('balance'), render: (e) => {
      const ok = Math.abs(Number(e.debit_total) - Number(e.credit_total)) < 0.01;
      return ok ? <span className="inline-flex items-center gap-1 text-ui-success dark:text-ui-success text-xs font-semibold"><Scale className="w-3.5 h-3.5" />{formatCurrency(Number(e.debit_total), currency, lang)}</span> : <span className="text-ui-danger text-xs font-semibold">{t('notBalanced')}</span>;
    } },
    { key: 'actions', header: t('actions'), render: (e) => <Button size="sm" variant="outline" onClick={() => { void openJournal(e); }}><Eye className="w-4 h-4" /> {t('view')}</Button> },
  ];

  const manualTotals = manualLines.reduce((acc, l) => ({
    debit: acc.debit + Number(l.debit || 0),
    credit: acc.credit + Number(l.credit || 0),
  }), { debit: 0, credit: 0 });
  const manualBalanced = Math.abs(manualTotals.debit - manualTotals.credit) < 0.01 && manualTotals.debit > 0;

  const addManualLine = () => setManualLines((ls) => [...ls, { account_id: '', debit: '', credit: '', note: '' }]);

  const submitManual = async () => {
    if (!mounted.current || !manualOpen || !effectiveBranchFilter || !accountsReady || !can('accounting.journal.post') || manualInFlight.current) return;
    if (!manualDesc.trim()) { show(t('required'), 'error'); return; }
    const lines = manualLines
      .map((l) => ({
        account_code: accounts.find((a) => a.id === l.account_id)?.code || '',
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
        note: l.note || null,
      }))
      .filter((l) => (l.debit > 0 || l.credit > 0) && l.account_code);
    if (lines.length === 0) { show(t('required'), 'error'); return; }
    const db = lines.reduce((s, l) => s + l.debit, 0);
    const cr = lines.reduce((s, l) => s + l.credit, 0);
    if (Math.abs(db - cr) > 0.001) { show(t('journalUnbalanced'), 'error'); return; }

    manualInFlight.current = true;
    setSaving(true);
    try {
      const { data, error } = await api.accounting.postManualJournal({
        p_branch_id: effectiveBranchFilter,
        p_description: manualDesc.trim(),
        p_lines: lines,
      });
      if (!mounted.current) return;
      if (error) { show(error.message, 'error'); return; }
      const r = data as { success: boolean; error?: string; detail?: string; entry_id?: string; entry_number?: string } | null;
      if (!r?.success) { show(r?.detail || r?.error || t('error'), 'error'); return; }
      show(`${t('manualJournal')} ${r.entry_number || ''}`, 'success');
      await logAudit('create', 'journal_entries', r.entry_id, { entry_number: r.entry_number, amount: db });
      if (!mounted.current) return;
      setManualOpen(false);
      setManualDesc('');
      setManualLines([]);
      void load();
    } catch (failure) {
      if (mounted.current) show(failure instanceof Error ? failure.message : t('error'), 'error');
    } finally {
      manualInFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <DesignSurface testId="journal-page">
      {loadError && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-ui-danger p-3 text-sm text-ui-danger">
        <span>{isAr ? 'تعذر تحميل القيود. تحقق من الاتصال أو صلاحيات الفرع.' : 'Could not load journals. Check the branch access or connection.'}</span>
        <Button size="sm" variant="outline" onClick={() => void load()}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
      </div>}
      {tableExpanded ? (
        <div data-testid="journal-expanded-workspace"
          className="fixed inset-0 z-[65] flex min-h-0 flex-col gap-2 overflow-hidden bg-ui-page p-2 sm:p-3">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <h2 className="text-base font-bold text-ui-text">{t('journalEntries')}</h2>
              <span className="rounded-lg border border-ui-border bg-ui-surface px-2 py-1 text-xs font-semibold text-ui-muted">
                {items.length} {isAr ? 'قيد' : 'entries'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {effectiveBranchFilter && can('accounting.journal.post') && (
                <Button size="sm" onClick={() => setManualOpen(true)}>
                  <Plus className="w-4 h-4" /> {t('postManualJournal')}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setTableExpanded(false)}>
                <Minimize2 className="w-4 h-4" />
                {isAr ? 'العرض العادي' : 'Normal view'}
              </Button>
            </div>
          </div>
          <div data-testid="journal-expanded-filters"
            className="flex shrink-0 flex-wrap items-end gap-2 rounded-xl border border-ui-border bg-ui-surface p-2">
            <div className="min-w-[170px] flex-[2]">
              <DesignSearch value={search} onChange={setSearch} className="w-full"
                label={t('search')} placeholder={t('search')} testId="journal-expanded-search" />
            </div>
            <Select label={t('referenceType')} value={refType} onChange={(e) => setRefType(e.target.value)}>
              <option value="">{t('allTypes')}</option>
              {Object.entries(REF_TYPE_KEYS).map(([value, key]) => <option key={value} value={value}>{t(key as never)}</option>)}
            </Select>
            <Input label={t('from')} type="date" value={from} min={history.minDate}
              onChange={(e) => setFrom(history.clampRange(e.target.value, to).from)} />
            <Input label={t('to')} type="date" value={to}
              onChange={(e) => { const allowed = history.clampRange(from, e.target.value); setFrom(allowed.from); setTo(allowed.to); }} />
          </div>
          <div data-testid="journal-expanded-table" className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <DataTable columns={columns} data={items} loading={loading} emptyMessage={t('noData')} />
          </div>
        </div>
      ) : (
        <>
          <DesignPageHeader
            title={t('journalEntries')}
            subtitle={t('journal')}
            actions={(
              <div className="flex flex-wrap items-center gap-2">
                <div data-testid="journal-search-panel" className="min-w-0">
                  <DesignSearch value={search} onChange={setSearch} className="min-w-[10rem]" label={t('search')} placeholder={t('search')} testId="journal-search" />
                </div>
                <Button size="sm" variant="outline" onClick={() => setTableExpanded(true)}>
                  <Maximize2 className="w-4 h-4" />
                  {isAr ? 'تكبير الجدول' : 'Expand table'}
                </Button>
                {effectiveBranchFilter && can('accounting.journal.post') && (
                  <Button size="sm" onClick={() => setManualOpen(true)}>
                    <Plus className="w-4 h-4" /> {t('postManualJournal')}
                  </Button>
                )}
              </div>
            )}
          />
          <WorkspaceControls filters active={!!(refType || from || to)}>
            <div className="grid gap-2">
              <Select label={t('referenceType')} value={refType} onChange={(e) => setRefType(e.target.value)}>
                <option value="">{t('allTypes')}</option>
                {Object.entries(REF_TYPE_KEYS).map(([value, key]) => <option key={value} value={value}>{t(key as never)}</option>)}
              </Select>
              <Input label={t('from')} type="date" value={from} min={history.minDate} onChange={(e) => setFrom(history.clampRange(e.target.value, to).from)} />
              <Input label={t('to')} type="date" value={to} onChange={(e) => { const allowed = history.clampRange(from, e.target.value); setFrom(allowed.from); setTo(allowed.to); }} />
            </div>
          </WorkspaceControls>
          <div className="grid grid-cols-1 gap-4 mb-6 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard title={t('journalEntries')} value={String(items.length)} icon={<Scale className="w-5 h-5" />} color="brand" />
            <StatCard title={t('totalDebit')} value={formatCurrency(items.reduce((sum, entry) => sum + Number(entry.debit_total), 0), currency, lang)} icon={<Scale className="w-5 h-5" />} color="blue" />
            <StatCard title={t('totalCredit')} value={formatCurrency(items.reduce((sum, entry) => sum + Number(entry.credit_total), 0), currency, lang)} icon={<Scale className="w-5 h-5" />} color="amber" />
            <StatCard title={t('balance')} value={formatCurrency(items.reduce((sum, entry) => sum + Number(entry.debit_total) - Number(entry.credit_total), 0), currency, lang)} icon={<Scale className="w-5 h-5" />} color="green" />
          </div>
          <DesignPanel testId="journal-table-panel">
            <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={items} loading={loading} emptyMessage={t('noData')} />
          </DesignPanel>
        </>
      )}

      <Modal open={!!viewing} onClose={closeJournal} title={viewing ? `${viewing.entry_number} - ${viewing.description || ''}` : ''} size="lg">
        {viewing && (
          <div className="space-y-4">
            <p className="text-sm text-ui-muted">{isAr ? 'فرع القيد:' : 'Journal branch:'} {branchName(viewing.branch_id)}</p>
            <div className="flex flex-wrap gap-4 text-sm">
              <div><span className="text-ui-subtle">{t('date')}: </span><span className="font-medium text-ui-text">{formatDateTime(viewing.entry_date, lang)}</span></div>
              <div><span className="text-ui-subtle">{t('referenceType')}: </span><span className="font-medium text-ui-text">{refLabel(viewing.reference_type)} {viewing.reference_number || ''}</span></div>
            </div>
            <div className="overflow-x-auto rounded-xl border border-ui-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-ui-border bg-ui-page-alt/60">
                    <th className="px-4 py-3 text-start font-semibold text-ui-muted text-xs uppercase tracking-wider">{t('accountCode')}</th>
                    <th className="px-4 py-3 text-start font-semibold text-ui-muted text-xs uppercase tracking-wider">{t('accountName')}</th>
                    <th className="px-4 py-3 text-start font-semibold text-ui-muted text-xs uppercase tracking-wider">{t('debit')}</th>
                    <th className="px-4 py-3 text-start font-semibold text-ui-muted text-xs uppercase tracking-wider">{t('credit')}</th>
                    <th className="px-4 py-3 text-start font-semibold text-ui-muted text-xs uppercase tracking-wider">{t('notes')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewing.lines || []).map((l) => (
                    <tr key={l.id} className="border-b border-ui-border">
                      <td className="px-4 py-3 font-mono text-ui-text">{l.code}</td>
                      <td className="px-4 py-3 text-ui-text">{l.account_name}</td>
                      <td className="px-4 py-3 text-ui-text">{l.debit > 0 ? formatCurrency(l.debit, currency, lang) : '-'}</td>
                      <td className="px-4 py-3 text-ui-text">{l.credit > 0 ? formatCurrency(l.credit, currency, lang) : '-'}</td>
                      <td className="px-4 py-3 text-ui-subtle dark:text-ui-subtle">{l.note || '-'}</td>
                    </tr>
                  ))}
                  <tr className="bg-ui-page-alt/60 font-semibold text-ui-text">
                    <td className="px-4 py-3" colSpan={2}>{t('total')}</td>
                    <td className="px-4 py-3">{formatCurrency((viewing.lines || []).reduce((s, l) => s + Number(l.debit), 0), currency, lang)}</td>
                    <td className="px-4 py-3">{formatCurrency((viewing.lines || []).reduce((s, l) => s + Number(l.credit), 0), currency, lang)}</td>
                    <td className="px-4 py-3"></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="flex justify-end gap-2">
              {can('accounting.reconciliation.manage') && viewStatus === 'POSTED'
                && viewing.reference_type !== 'journal_reversal' && (
                  <Button variant="danger" onClick={() => { reversalTarget.current = viewing.id; setReverseReason(''); setReverseOpen(true); }}>
                    <RotateCcw className="w-4 h-4" />
                    {isAr ? 'عكس القيد' : 'Reverse entry'}
                  </Button>
                )}
              {viewStatusLoading && (
                <span className="text-xs text-ui-muted self-center">{t('loading')}</span>
              )}
              <Button variant="secondary" onClick={closeJournal}>{t('close')}</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={reverseOpen && !!viewing && can('accounting.reconciliation.manage')}
        onClose={() => { if (!reversing) setReverseOpen(false); }}
        title={isAr ? 'تأكيد عكس القيد' : 'Confirm journal reversal'}>
        <div className="space-y-4">
          <p className="text-sm text-ui-muted">{isAr ? 'فرع القيد:' : 'Journal branch:'} {branchName(viewing?.branch_id ?? null)} · {isAr ? 'المستخدم:' : 'Operator:'} {actorLabel}</p>
          <p className="text-sm text-ui-muted">
            {isAr
              ? `سيتم إنشاء قيد عكسي مستقل للقيد ${viewing?.entry_number || ''}، مع الاحتفاظ بالقيد الأصلي وسجل التدقيق. لا يمكن التراجع عن هذه العملية بحذف القيد.`
              : `A separate reversing entry will be posted for ${viewing?.entry_number || ''}. The original entry and audit trail will remain intact.`}
          </p>
          <Input label={isAr ? 'سبب العكس' : 'Reversal reason'} value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder={isAr ? 'مثال: إلغاء قيد تجريبي قبل التسليم' : 'e.g. Reversing a demo entry before handover'} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={reversing} onClick={() => setReverseOpen(false)}>{t('cancel')}</Button>
            <Button variant="danger" disabled={reversing || reverseReason.trim().length < 3}
              onClick={() => { void submitReversal(); }}>
              <RotateCcw className="w-4 h-4" />
              {reversing ? t('loading') : (isAr ? 'تأكيد عكس القيد' : 'Confirm reversal')}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={manualOpen} onClose={() => { setManualOpen(false); setManualDesc(''); setManualLines([]); }} title={t('postManualJournal')} size="lg">
        <div className="space-y-4">
          <p className="text-sm text-ui-muted">{isAr ? 'فرع الترحيل:' : 'Posting branch:'} {branchName(effectiveBranchFilter)} · {isAr ? 'المستخدم:' : 'Operator:'} {actorLabel}</p>
          {!accountsReady && <p role="status" className="text-sm text-ui-muted">{isAr ? 'الحسابات غير جاهزة للترحيل بعد.' : 'Accounts are not ready for posting yet.'}</p>}
          <Input label={t('description')} value={manualDesc} onChange={(e) => setManualDesc(e.target.value)} placeholder={t('description')} />
          <div className="space-y-3">
            {manualLines.map((l, i) => (
              <div key={i} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end p-3 rounded-xl bg-ui-page-alt dark:bg-navy-800/60">
                <div className="sm:col-span-5">
                  <Select label={t('accountName')} value={l.account_id} onChange={(e) => setManualLines((ls) => ls.map((x, j) => j === i ? { ...x, account_id: e.target.value } : x))}>
                    <option value="">{t('selectAccount')}</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {isAr ? a.name : (a.name_en || a.name)}</option>)}
                  </Select>
                </div>
                <div className="sm:col-span-2">
                  <Input label={t('debit')} type="number" value={l.debit} onChange={(e) => setManualLines((ls) => ls.map((x, j) => j === i ? { ...x, debit: e.target.value } : x))} />
                </div>
                <div className="sm:col-span-2">
                  <Input label={t('credit')} type="number" value={l.credit} onChange={(e) => setManualLines((ls) => ls.map((x, j) => j === i ? { ...x, credit: e.target.value } : x))} />
                </div>
                <div className="sm:col-span-2">
                  <Input label={t('notes')} value={l.note} onChange={(e) => setManualLines((ls) => ls.map((x, j) => j === i ? { ...x, note: e.target.value } : x))} />
                </div>
                <div className="sm:col-span-1">
                  <Button variant="danger" size="sm" onClick={() => setManualLines((ls) => ls.length > 1 ? ls.filter((_, j) => j !== i) : ls)} disabled={manualLines.length === 1}><Trash2 className="w-4 h-4" /></Button>
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <Button variant="outline" size="sm" onClick={addManualLine}><Plus className="w-4 h-4" /> {t('addLine')}</Button>
            <div className="text-sm">
              <span className="text-ui-subtle">{t('totalDebit')}: </span>
              <span className={`font-bold ${manualBalanced ? 'text-ui-success dark:text-ui-success' : 'text-ui-danger'}`}>{formatCurrency(manualTotals.debit, currency, lang)}</span>
              <span className="mx-2 text-ui-muted">|</span>
              <span className="text-ui-subtle">{t('totalCredit')}: </span>
              <span className={`font-bold ${manualBalanced ? 'text-ui-success dark:text-ui-success' : 'text-ui-danger'}`}>{formatCurrency(manualTotals.credit, currency, lang)}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => { setManualOpen(false); setManualDesc(''); setManualLines([]); }}>{t('cancel')}</Button>
            <Button onClick={submitManual} disabled={saving || !accountsReady}><Plus className="w-4 h-4" /> {saving ? t('loading') : t('postManualJournal')}</Button>
          </div>
        </div>
      </Modal>
    </DesignSurface>
  );
}
