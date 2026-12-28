import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { businessDateISO } from '@/lib/businessTime';
import { sumOpenBalances } from '../openBalances';
import { useServerListSearch } from '@/hooks/useServerListSearch';
import { RecordFocus, useRecordFocus } from '@/components/RecordFocus';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { APP_ROUTES } from '@/core/navigation/routes';
import { paymentPartyContext } from '@/features/accounting/paymentPartyContext';
import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';
import { resolveMasterRecordBranch } from '@/lib/masterRecordScope';
import { Plus, Edit2, Trash2, Trophy, FileText, Building2, Wallet, MapPin, LayoutGrid, List, ArrowUpDown, Mail, Phone, X } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader } from '@/components/design/DesignSurface';
import { DesignSearch } from '@/components/design/DesignSearch';
import { PartyRegisterTools } from '../components/PartyRegisterTools';
import { DesignPanel } from '@/components/design/DesignPanel';
import { DesignPagination } from '@/components/design/DesignPagination';
import { WorkspaceMeter } from '@/components/design/WorkspaceIndicators';
import { DataTable, type Column } from '@/components/DataTable';
import { StatCard } from '@/components/PageHeader';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Input, Select, Textarea } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { BranchBadge } from '@/components/BranchBadge';
import { BusinessAttributesFields } from '@/features/shared/BusinessAttributesFields';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { formatDate, formatCurrency } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import { useGuidedWorkflow } from '@/core/guard';
import { SupplierStatementModal } from '../components/SupplierStatementModal';
import type { Supplier, SupplierEvaluationRow } from '@/lib/types';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';

export function SuppliersPage() {
  const { t, lang } = useLanguage();
  const { show } = useToast();
  const can = useCan();
  const record = useRecordFocus();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const { runtime, canAccessPath } = useOrganizationModules();
  const supplierLabel = runtime.terminology.supplier[lang === 'ar' ? 'ar' : 'en'];
  const { guidedContext, completePrerequisiteAndReturn } = useGuidedWorkflow();
  const canViewSuppliers = can('suppliers.view');
  const canViewStatement = can('purchases.view') || can('accounts.view');
  const { search, setSearch, searchTerm, submitSearch } = useServerListSearch();
  const { rows: items, loading, total, hasMore, loadMore, loadingMore, refresh: reloadSuppliers, fetchAll: fetchAllSuppliers } = usePaginatedRows<Supplier>({
    table: 'suppliers',
    filters: record.id ? [{ column: 'id', value: record.id }] : undefined,
    select: '*',
    order: { column: 'created_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    enabled: canViewSuppliers,
    search: { term: searchTerm, columns: ['name', 'name_en', 'phone'] },
    pageSize: 100,
  });
  const [supplierView, setSupplierView] = useState<'all' | 'outstanding'>('all');
  const [sortBy, setSortBy] = useState<'recent' | 'name' | 'balance'>('recent');
  const [viewMode, setViewMode] = useState<'cards' | 'list'>('cards');
  const [selectedSupplier, setSelectedSupplier] = useState<Supplier | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const mutationLock = useRef(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [statementSupplier, setStatementSupplier] = useState<Supplier | null>(null);
  const [showEvaluation, setShowEvaluation] = useState(false);
  const [evaluation, setEvaluation] = useState<SupplierEvaluationRow[]>([]);
  const [evLoading, setEvLoading] = useState(false);
  const [balanceStatus, setBalanceStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [retry, setRetry] = useState(0);
  const [openBalances, setOpenBalances] = useState<Record<string, number>>({});
  const { effectiveSettings } = useSettings();
  const { branches } = useBranches();
  const currency = effectiveSettings(branchFilter)?.currency || 'EGP';
  const [form, setForm] = useState({ name: '', name_en: '', phone: '', email: '', address: '', tax_number: '', balance: 0, notes: '', branch_id: '' });
  const [businessAttributes, setBusinessAttributes] = useState<Record<string, unknown>>({});

  const { selectedBranchIds, scopeKey } = branchScope;
  useEffect(() => {
    let cancelled = false;
    const loadOpenBalances = async () => {
      setOpenBalances({});
      setBalanceStatus('loading');
      try {
        const asOf = businessDateISO();
        const groups = await Promise.all((canViewSuppliers ? [...new Set(selectedBranchIds)] : []).map(async (branchId) => {
          const { data, error } = await api.accounting.getApAging({ p_branch_id: branchId, p_as_of: asOf });
          if (error || !Array.isArray(data)) throw new Error('Aging unavailable');
          return data;
        }));
        if (cancelled) return;
        setOpenBalances(sumOpenBalances(groups));
        setBalanceStatus('ready');
      } catch {
        if (!cancelled) setBalanceStatus('failed');
      }
    };
    void loadOpenBalances();
    return () => { cancelled = true; };
  }, [canViewSuppliers, scopeKey, selectedBranchIds, retry]);

  const ready = balanceStatus === 'ready';
  const balanceFor = useCallback((supplier: Supplier) => Number(openBalances[supplier.id] || 0), [openBalances]);
  const outstandingCount = useMemo(() => items.filter((s) => balanceFor(s) > 0).length, [items, balanceFor]);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    const base = items.filter((s) => {
      if (record.id) return s.id === record.id;
      if (supplierView === 'outstanding' && balanceFor(s) <= 0) return false;
      return !term || s.name.toLowerCase().includes(term) || s.name_en?.toLowerCase().includes(term) || s.phone?.includes(term);
    });
    if (sortBy === 'name') return [...base].sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'balance') return [...base].sort((a, b) => balanceFor(b) - balanceFor(a));
    return base;
  }, [items, record.id, supplierView, search, sortBy, balanceFor]);

  useEffect(() => {
    if (!selectedSupplier) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelectedSupplier(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedSupplier]);

  const openAdd = () => { setEditing(null); setBusinessAttributes({}); setForm({ name: '', name_en: '', phone: '', email: '', address: '', tax_number: '', balance: 0, notes: '', branch_id: branchFilter || '' }); setModalOpen(true); };
  useQuickCreateIntent({
    ready: !!branchFilter && !branchScope.loading && branchScope.selectedBranchSet.has(branchFilter),
    allowed: can('suppliers.manage'),
    blocked: modalOpen || !!deleteId || saving || !!selectedSupplier || !!statementSupplier || showEvaluation || !!record.id,
    open: openAdd,
  });
  const openEdit = (s: Supplier) => { setEditing(s); setBusinessAttributes(((s as Supplier & { business_attributes?: Record<string, unknown> }).business_attributes) || {}); setForm({ name: s.name, name_en: s.name_en || '', phone: s.phone || '', email: s.email || '', address: s.address || '', tax_number: s.tax_number || '', balance: s.balance, notes: s.notes || '', branch_id: s.branch_id || branchFilter || '' }); setModalOpen(true); };

  const save = async () => {
    if (mutationLock.current || !can('suppliers.manage')) return;
    if (!form.name.trim()) { show(t('required'), 'error'); return; }
    const targetBranch = resolveMasterRecordBranch(branchScope.selectedBranchSet, form.branch_id, editing);
    if (!targetBranch || branchScope.loading) {
      show(lang === 'ar' ? 'الفرع المحدد غير متاح. راجع اختيار الفروع قبل الحفظ.' : 'The record branch is unavailable. Review the selected branches before saving.', 'error');
      return;
    }
    mutationLock.current = true;
    setSaving(true);
    try {
      const details = { name: form.name, name_en: form.name_en, phone: form.phone, email: form.email, address: form.address, tax_number: form.tax_number, notes: form.notes, business_attributes: businessAttributes };
      const result = editing
        ? await supabase.from('suppliers').update(details).eq('id', editing.id).eq('branch_id', targetBranch).select('id,branch_id').maybeSingle()
        : await supabase.from('suppliers').insert({ ...details, branch_id: targetBranch, balance: 0 }).select('id,branch_id').maybeSingle();
      if (result.error || !result.data?.id || result.data.branch_id !== targetBranch) {
        show(result.error?.message || (lang === 'ar' ? 'لم يتم تأكيد الحفظ. راجع السجل قبل إعادة المحاولة.' : 'Save was not confirmed. Review the record before retrying.'), 'error');
        reloadSuppliers();
        return;
      }
      await logAudit(editing ? 'update' : 'create', 'suppliers', result.data.id);
      if (editing && selectedSupplier?.id === editing.id) setSelectedSupplier(prev => prev ? { ...prev, ...details } : null);
      show(t('saveSuccess'), 'success');
      setModalOpen(false);
      reloadSuppliers();
      if (!editing && guidedContext?.missingStep.key.includes('supplier')) {
        setTimeout(() => { completePrerequisiteAndReturn(); }, 500);
      }
    } catch {
      show(lang === 'ar' ? 'تعذر تأكيد الحفظ. راجع السجل قبل إعادة المحاولة.' : 'The save outcome is uncertain. Review the record before retrying.', 'error');
      reloadSuppliers();
    } finally {
      setSaving(false);
      mutationLock.current = false;
    }
  };

  const remove = async () => {
    if (!deleteId || !can('suppliers.manage') || mutationLock.current) return;
    const removedId = deleteId;
    const existing = items.find(item => item.id === removedId);
    const targetBranch = existing && resolveMasterRecordBranch(branchScope.selectedBranchSet, null, existing);
    if (!targetBranch || branchScope.loading) {
      show(lang === 'ar' ? 'لم يتم حذف السجل؛ راجع الفرع وأعد تحميل القائمة.' : 'No deletion was confirmed; review branch scope and refresh.', 'error');
      return;
    }
    mutationLock.current = true;
    try {
      const { data, error } = await supabase.from('suppliers').delete().eq('id', removedId).eq('branch_id', targetBranch).select('id').maybeSingle();
      if (error || data?.id !== removedId) {
        show(error?.message || (lang === 'ar' ? 'لم يتم تأكيد الحذف. راجع القائمة أولاً.' : 'Deletion was not confirmed. Review the list first.'), 'error');
        reloadSuppliers();
        return;
      }
      show(t('deleteSuccess'), 'success');
      await logAudit('delete', 'suppliers', removedId);
      if (selectedSupplier?.id === removedId) setSelectedSupplier(null);
      setDeleteId(null);
      reloadSuppliers();
    } catch {
      show(lang === 'ar' ? 'تعذر تأكيد الحذف. راجع القائمة أولاً.' : 'The deletion outcome is uncertain. Review the list first.', 'error');
      reloadSuppliers();
    } finally {
      mutationLock.current = false;
    }
  };

  const loadEvaluation = async () => {
    setEvLoading(true);
    const { data } = await api.procurement.getSupplierEvaluation({ p_branch_id: branchFilter || null });
    setEvaluation(((data as SupplierEvaluationRow[]) || []).map((r) => ({ ...r, id: r.supplier_id })));
    setEvLoading(false);
  };

  const toggleEvaluation = () => {
    const next = !showEvaluation;
    setShowEvaluation(next);
    if (next) loadEvaluation();
  };

  const columns: Column<Supplier>[] = [
    { key: 'name', header: t('name'), render: (s) => <span className="font-medium text-ui-text">{s.name}</span> },
    { key: 'branch', header: t('branch'), filterValue: (s) => branches.find((b) => b.id === s.branch_id)?.name || '', exportValue: (s) => branches.find((b) => b.id === s.branch_id)?.name || '', render: (s) => <BranchBadge name={branches.find((b) => b.id === s.branch_id)?.name || '-'} /> },
    { key: 'phone', header: t('phone'), render: (s) => s.phone || '-' },
    { key: 'email', header: t('emailField'), render: (s) => s.email || '-' },
    { key: 'address', header: t('address'), render: (s) => s.address || '-' },
    { key: 'balance', header: t('amount'), filterValue: balanceFor, exportValue: balanceFor, render: (s) => {
      const balance = balanceFor(s);
      return <span className={balance > 0 ? 'text-ui-danger font-medium' : ''}>{ready ? formatCurrency(balance, currency, lang) : '—'}</span>;
    } },
    { key: 'actions', header: t('actions'), filterable: false, render: (s) => (
      <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
        {canViewStatement && (
          <button
            onClick={() => setStatementSupplier(s)}
            className="p-1.5 rounded-md hover:bg-ui-primary-soft text-ui-primary"
            title={lang === 'ar' ? 'كشف حساب المورد' : 'Supplier statement'}
            data-testid={`supplier-statement-${s.id}`}
          ><FileText className="w-4 h-4" /></button>
        )}
        {can('suppliers.manage') && (
          <button onClick={() => openEdit(s)} className="ui-icon-action ui-icon-action-info"><Edit2 className="w-4 h-4" /></button>
        )}
        {can('suppliers.manage') && (
          <button onClick={() => setDeleteId(s.id)} className="ui-icon-action ui-icon-action-danger"><Trash2 className="w-4 h-4" /></button>
        )}
      </div>
    )},
  ];

  const evaluationColumns: Column<SupplierEvaluationRow>[] = [
    { key: 'supplier_name', header: t('supplier'), render: (r) => <span className="font-medium text-ui-text">{r.supplier_name}</span> },
    { key: 'orders_count', header: t('ordersCount'), render: (r) => r.orders_count },
    { key: 'total_purchased', header: t('totalPurchases'), render: (r) => <span className="font-semibold">{formatCurrency(r.total_purchased, currency, lang)}</span> },
    { key: 'total_returned', header: t('totalReturned'), render: (r) => formatCurrency(r.total_returned, currency, lang) },
    { key: 'return_rate', header: t('returnRate'), render: (r) => `${r.return_rate}%` },
    { key: 'avg_order_value', header: t('avgOrderValue'), render: (r) => formatCurrency(r.avg_order_value, currency, lang) },
    { key: 'quotations_count', header: t('quotationsCount'), render: (r) => r.quotations_count },
    { key: 'last_purchase_at', header: t('lastPurchaseAt'), render: (r) => (r.last_purchase_at ? formatDate(r.last_purchase_at, lang) : '-') },
  ];

  const totalPayables = filtered.reduce((sum, s) => sum + Math.max(0, balanceFor(s)), 0);
  const unpaidSuppliers = filtered.filter((s) => balanceFor(s) > 0).length;
  const ar = lang === 'ar';

  return (
    <DesignSurface testId="suppliers-page">
      {record.id && <RecordFocus onClear={record.clear} />}
      <DesignPageHeader
        title={supplierLabel}
        subtitle={ar ? 'إدارة الموردين والأرصدة المستحقة وكشوف الحساب' : 'Manage suppliers, open payables and account statements'}
        actions={
        <>
          {can('purchases.evaluation') && (
            <Button variant="outline" size="sm" onClick={toggleEvaluation} data-testid="suppliers-evaluation"><Trophy className="w-4 h-4" /> {t('supplierEvaluation')}</Button>
          )}
          {can('suppliers.manage') && (
            <Button size="sm" onClick={openAdd} data-testid="suppliers-add"><Plus className="w-4 h-4" /> {t('add')}</Button>
          )}
        </>
      } />
      {balanceStatus === 'failed' && <div role="alert">
        {ar ? 'تعذر تحميل أرصدة الموردين.' : 'Supplier balances unavailable.'}
        <Button onClick={() => setRetry((n) => n + 1)}>{ar ? 'إعادة المحاولة' : 'Retry'}</Button>
      </div>}
      {showEvaluation ? (
        <DesignPanel testId="suppliers-evaluation-panel">
          <DataTable renderDesktopTable={renderPremierDesktopTable} tableId="supplier-evaluation" columns={evaluationColumns} data={evaluation} loading={evLoading} emptyMessage={t('noData')} enableExport={can('purchases.evaluation')} exportFilename="supplier-evaluation" />
        </DesignPanel>
      ) : (
        <>
          <section className="premier-refresh-stagger grid gap-3.5 sm:grid-cols-3">
            <StatCard title={ar ? 'إجمالي الموردين' : 'Total suppliers'} value={String(items.length)} icon={<Building2 className="h-4 w-4" />} color="brand" />
            <StatCard title={ar ? 'أرصدة مستحقة للموردين' : 'Open payables'} value={ready ? formatCurrency(totalPayables, currency, lang) : '—'} icon={<Wallet className="h-4 w-4" />} color="amber" trend={unpaidSuppliers > 0 ? (ar ? `${unpaidSuppliers} مورد` : `${unpaidSuppliers} open`) : undefined} />
            <StatCard title={ar ? 'الفروع النشطة' : 'Branches'} value={String(branches.length)} icon={<MapPin className="h-4 w-4" />} color="green" />
          </section>
          <DesignPanel testId="suppliers-table-panel" bodyClassName="p-4 sm:p-5">
            <PartyRegisterTools testId="suppliers-register-tools">
              <div className="flex min-w-0 flex-wrap items-center gap-2" role="tablist" aria-label={ar ? 'تصفية الموردين' : 'Supplier filters'}>
                {([
                  { key: 'all', label: ar ? 'الكل' : 'All suppliers', count: items.length },
                  { key: 'outstanding', label: ar ? 'أرصدة مستحقة' : 'Open payables', count: ready ? outstandingCount : undefined },
                ] as const).map((tab) => {
                  const active = supplierView === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSupplierView(tab.key)}
                      className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-1.5 text-[13px] font-semibold transition-all ${
                        active ? 'border-ui-text bg-ui-text text-ui-surface shadow-ui-sm' : 'border-ui-border bg-ui-surface text-ui-muted hover:border-ui-border-strong hover:text-ui-text'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className={`tabular-nums text-[11px] ${active ? 'opacity-75' : 'text-ui-subtle'}`}>{tab.count}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 sm:flex-initial">
                <DesignSearch value={search} onChange={setSearch} onSubmitSearch={submitSearch} placeholder={t('search')} label={t('search')} testId="suppliers-search" className="min-w-0 w-full sm:w-56 xl:w-64" />
                <label className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-ui-border bg-ui-surface px-3 text-xs font-semibold text-ui-muted shadow-ui-sm">
                  <ArrowUpDown className="h-3.5 w-3.5 text-ui-subtle" />
                  <select
                    value={sortBy}
                    onChange={(event) => setSortBy(event.target.value as 'recent' | 'name' | 'balance')}
                    aria-label={ar ? 'ترتيب الموردين' : 'Sort suppliers'}
                    className="bg-transparent text-xs font-semibold text-ui-text outline-none"
                  >
                    <option value="recent">{ar ? 'الأحدث' : 'Most recent'}</option>
                    <option value="name">{ar ? 'الاسم أ-ي' : 'Name A–Z'}</option>
                    <option value="balance">{ar ? 'الأعلى رصيداً' : 'Open balance'}</option>
                  </select>
                </label>
                <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-ui-border bg-ui-page-alt p-1" role="group" aria-label={ar ? 'طريقة العرض' : 'View mode'}>
                  <button type="button" onClick={() => setViewMode('cards')} aria-pressed={viewMode === 'cards'} title={ar ? 'عرض البطاقات' : 'Cards view'} className={`grid h-8 w-8 place-items-center rounded-full transition-all ${viewMode === 'cards' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}>
                    <LayoutGrid className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => setViewMode('list')} aria-pressed={viewMode === 'list'} title={ar ? 'عرض الجدول' : 'Table view'} className={`grid h-8 w-8 place-items-center rounded-full transition-all ${viewMode === 'list' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}>
                    <List className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </PartyRegisterTools>
            {viewMode === 'cards' ? (
              loading ? (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {Array.from({ length: 6 }).map((_, idx) => <div key={idx} className="h-44 animate-pulse rounded-[20px] border border-ui-border bg-ui-page-alt" />)}
                </div>
              ) : filtered.length === 0 ? (
                <div className="rounded-[20px] border border-dashed border-ui-border bg-ui-page-alt/60 py-14 text-center text-sm text-ui-muted">{t('noData')}</div>
              ) : (
                <div className="premier-refresh-stagger grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {filtered.map((s) => {
                    const balance = balanceFor(s);
                    const branchName = branches.find((b) => b.id === s.branch_id)?.name || '—';
                    return (
                      <article
                        key={s.id}
                        onClick={() => setSelectedSupplier(s)}
                        className="premier-refresh-subcard group flex h-full min-w-0 cursor-pointer flex-col justify-between overflow-hidden p-4"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-ui-primary-soft text-sm font-bold text-ui-primary">
                                {s.name.trim().slice(0, 2).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <h3 className="truncate text-[15px] font-semibold text-ui-text group-hover:text-ui-primary">{s.name}</h3>
                                <p className="truncate text-xs text-ui-muted">{s.phone || s.email || '—'}</p>
                              </div>
                            </div>
                            {balance > 0 && <Badge variant="warning" size="sm" className="shrink-0">{ar ? 'مستحق' : 'Open'}</Badge>}
                          </div>
                          <div className="mt-3 flex items-center gap-1.5 text-xs text-ui-muted">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-ui-subtle" />
                            <span className="truncate">{s.address || branchName}</span>
                          </div>
                        </div>
                        <div className="mt-3.5">
                          <div className="grid grid-cols-2 gap-3 border-t border-ui-border pt-3">
                            <div className="min-w-0">
                              <p className="truncate text-[11px] font-medium text-ui-subtle">{t('amount')}</p>
                              <p className={`mt-0.5 truncate text-sm font-bold tabular-nums ${balance > 0 ? 'text-ui-danger' : 'text-ui-text'}`}>{ready ? formatCurrency(balance, currency, lang) : '—'}</p>
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-[11px] font-medium text-ui-subtle">{t('branch')}</p>
                              <p className="mt-0.5 truncate text-sm font-semibold text-ui-text">{branchName}</p>
                            </div>
                          </div>
                          {balance > 0 && totalPayables > 0 && (
                            <div className="mt-2.5">
                              <WorkspaceMeter value={balance} max={totalPayables} tone="warning" height="xs" />
                            </div>
                          )}
                          {(canViewStatement || can('suppliers.manage')) && (
                            <div className="mt-3 flex items-center justify-end gap-1 border-t border-ui-border pt-2.5" onClick={(e) => e.stopPropagation()}>
                              {canViewStatement && (
                                <button type="button" onClick={() => setStatementSupplier(s)} className="ui-icon-action ui-icon-action-info" title={ar ? 'كشف حساب المورد' : 'Supplier statement'} data-testid={`supplier-statement-${s.id}`}>
                                  <FileText className="h-4 w-4" />
                                </button>
                              )}
                              {can('suppliers.manage') && <button type="button" onClick={() => openEdit(s)} className="ui-icon-action ui-icon-action-info"><Edit2 className="h-4 w-4" /></button>}
                              {can('suppliers.manage') && <button type="button" onClick={() => setDeleteId(s.id)} className="ui-icon-action ui-icon-action-danger"><Trash2 className="h-4 w-4" /></button>}
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )
            ) : (
            <DataTable renderDesktopTable={renderPremierDesktopTable}
              tableId="suppliers"
              columns={columns}
              data={filtered}
              loading={loading}
              emptyMessage={t('noData')}
              onRowClick={can('suppliers.manage') ? openEdit : undefined}
              enableExport={ready && can('suppliers.manage')}
              enableTemplate={can('suppliers.manage')}
              exportFilename="suppliers"
              exportDataProvider={async () => {
                const all = await fetchAllSuppliers();
                const term = search.trim().toLowerCase();
                return term
                  ? all.filter((supplier) => supplier.name.toLowerCase().includes(term) || supplier.phone?.includes(search))
                  : all;
              }}
              templateFilename="suppliers-template"
            />
            )}
            <DesignPagination loaded={items.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />
          </DesignPanel>
        </>
      )}
      {selectedSupplier && (
        <div className="fixed inset-0 z-[75] flex justify-end p-2.5 sm:p-3.5" dir={ar ? 'rtl' : 'ltr'}>
          <div className="absolute inset-0 bg-ui-text/30 backdrop-blur-sm" onClick={() => setSelectedSupplier(null)} aria-hidden="true" />
          <aside role="dialog" aria-modal="true" aria-label={selectedSupplier.name} className="premier-refresh-drawer relative z-10 flex h-full w-full max-w-[460px] flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-3 border-b border-ui-border px-6 py-5">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-ui-primary-soft text-base font-bold text-ui-primary">
                  {selectedSupplier.name.trim().slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-bold text-ui-text">{selectedSupplier.name}</h2>
                  <p className="truncate text-xs text-ui-muted">{branches.find((b) => b.id === selectedSupplier.branch_id)?.name || '—'}</p>
                </div>
              </div>
              <button type="button" onClick={() => setSelectedSupplier(null)} aria-label={ar ? 'إغلاق' : 'Close'} className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-ui-border bg-ui-page-alt text-ui-muted hover:text-ui-text">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-[16px] border border-ui-border bg-ui-surface p-3.5 shadow-ui-sm">
                  <p className="text-xs text-ui-muted">{t('amount')}</p>
                  <p className={`mt-1 text-xl font-bold tabular-nums ${balanceFor(selectedSupplier) > 0 ? 'text-ui-danger' : 'text-ui-text'}`}>
                    {ready ? formatCurrency(balanceFor(selectedSupplier), currency, lang) : '—'}
                  </p>
                </div>
                <div className="rounded-[16px] border border-ui-border bg-ui-surface p-3.5 shadow-ui-sm">
                  <p className="text-xs text-ui-muted">{ar ? 'الرقم الضريبي' : 'Tax number'}</p>
                  <p className="mt-1 truncate text-base font-bold text-ui-text tabular-nums">{selectedSupplier.tax_number || '—'}</p>
                </div>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="rounded-[16px] border border-ui-border bg-ui-page-alt p-3.5 sm:col-span-2">
                  <div className="flex items-center gap-2 text-xs text-ui-muted"><Mail className="h-3.5 w-3.5 text-ui-primary" /><span>{t('emailField')}</span></div>
                  <p className="mt-1 truncate text-sm font-semibold text-ui-text">{selectedSupplier.email || '—'}</p>
                </div>
                <div className="rounded-[16px] border border-ui-border bg-ui-page-alt p-3.5">
                  <div className="flex items-center gap-2 text-xs text-ui-muted"><Phone className="h-3.5 w-3.5 text-ui-primary" /><span>{t('phone')}</span></div>
                  <p dir="auto" className="mt-1 truncate text-sm font-semibold text-ui-text tabular-nums">{selectedSupplier.phone || '—'}</p>
                </div>
                <div className="rounded-[16px] border border-ui-border bg-ui-page-alt p-3.5">
                  <div className="flex items-center gap-2 text-xs text-ui-muted"><MapPin className="h-3.5 w-3.5 text-ui-primary" /><span>{t('address')}</span></div>
                  <p className="mt-1 truncate text-sm font-semibold text-ui-text">{selectedSupplier.address || '—'}</p>
                </div>
              </div>
              {canViewSuppliers && can('accounts.view') && can('procurement.payment.create') && canAccessPath(APP_ROUTES.payments) &&
                !branchScope.loading && !!branchFilter && branchScope.actionBranchId === branchFilter &&
                branchScope.selectedBranchSet.has(branchFilter) && selectedSupplier.branch_id === branchFilter &&
                ready && balanceFor(selectedSupplier) > 0 && (
                <Link to={APP_ROUTES.payments + '?view=ap&new=1'}
                  state={paymentPartyContext('ap', branchFilter, selectedSupplier.id)}
                  onClick={() => setSelectedSupplier(null)} data-testid="supplier-detail-pay"
                  className="flex items-center gap-2 rounded-[14px] border border-ui-border bg-ui-page-alt px-3.5 py-2.5 text-sm font-semibold text-ui-text hover:border-ui-primary/40">
                  <Wallet className="h-4 w-4 text-ui-primary" /> {ar ? 'سداد للمورد' : 'Pay this supplier'}
                </Link>
              )}

              {selectedSupplier.notes && (
                <div className="rounded-[16px] border border-ui-border bg-ui-page-alt p-3.5">
                  <p className="text-xs font-semibold text-ui-muted">{t('notes')}</p>
                  <p className="mt-1 text-sm text-ui-text">{selectedSupplier.notes}</p>
                </div>
              )}
            </div>
            {(canViewStatement || can('suppliers.manage')) && (
              <div className="flex flex-wrap items-center gap-2 border-t border-ui-border bg-ui-surface px-6 py-4">
                {canViewStatement && (
                  <Button variant="outline" onClick={() => setStatementSupplier(selectedSupplier)}>
                    <FileText className="h-4 w-4" />
                    <span>{ar ? 'كشف الحساب' : 'Statement'}</span>
                  </Button>
                )}
                {can('suppliers.manage') && (
                  <Button className="flex-1" onClick={() => { const target = selectedSupplier; setSelectedSupplier(null); openEdit(target); }}>
                    <Edit2 className="h-4 w-4" />
                    <span>{t('edit')}</span>
                  </Button>
                )}
                {can('suppliers.manage') && (
                  <Button variant="outline" onClick={() => { const id = selectedSupplier.id; setSelectedSupplier(null); setDeleteId(id); }}>
                    <Trash2 className="h-4 w-4 text-ui-danger" />
                    <span>{t('delete')}</span>
                  </Button>
                )}
              </div>
            )}
          </aside>
        </div>
      )}
      <Modal open={modalOpen} onClose={() => { if (!mutationLock.current) setModalOpen(false); }} closeDisabled={saving} title={editing ? `${t('edit')} — ${supplierLabel}` : `${t('add')} — ${supplierLabel}`}>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input label={t('name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            <Input label={t('nameEn')} value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} />
            <Input label={t('phone')} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <Input label={t('emailField')} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <Input label={t('address')} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            <Input label="Tax Number" value={form.tax_number} onChange={(e) => setForm({ ...form, tax_number: e.target.value })} />
          </div>
          {editing || branchFilter ? (
            <Input label={t('branch')} value={branches.find(b => b.id === form.branch_id)?.name || '—'} readOnly />
          ) : (
            <Select label={t('branch')} value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}>
              <option value="">--</option>
              {branches.filter(b => branchScope.selectedBranchSet.has(b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          <Textarea label={t('notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
          <BusinessAttributesFields entity="supplier" value={businessAttributes} onChange={setBusinessAttributes} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={() => setModalOpen(false)}>{t('cancel')}</Button>
            <Button onClick={save} busy={saving} disabled={saving}>{t('save')}</Button>
          </div>
        </div>
      </Modal>
      <SupplierStatementModal
        open={!!statementSupplier}
        supplierId={statementSupplier?.id || null}
        branchId={statementSupplier?.branch_id || null}
        currency={currency}
        onClose={() => setStatementSupplier(null)}
      />
      <ConfirmDialog open={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={remove} title={t('delete')} message={t('confirmDelete')} confirmLabel={t('delete')} cancelLabel={t('cancel')} />
    </DesignSurface>
  );
}