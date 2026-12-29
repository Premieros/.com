import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useState, useMemo, useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { APP_ROUTES } from '@/core/navigation/routes';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { Plus, Edit2, Trash2, Coins, Landmark, ShieldCheck } from 'lucide-react';
import { OrganizationAccountSyncWorkbench } from './OrganizationAccountSyncWorkbench';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPanel, DesignPagination } from '@/components/design';
import { useDirectWorkspaceControls } from '@/components/design/DesignSurface';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { StatCard } from '@/components/PageHeader';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { formatCurrency } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useSettings } from '@/context/SettingsContext';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import type { ChartOfAccount, AccountType, TrialBalanceRow } from '@/lib/types';

const ACCOUNT_TYPES: { value: AccountType; labelKey: 'typeAsset' | 'typeLiability' | 'typeEquity' | 'typeIncome' | 'typeExpense' }[] = [
  { value: 'asset', labelKey: 'typeAsset' },
  { value: 'liability', labelKey: 'typeLiability' },
  { value: 'equity', labelKey: 'typeEquity' },
  { value: 'income', labelKey: 'typeIncome' },
  { value: 'expense', labelKey: 'typeExpense' },
];

export function AccountsPage() {
  const { t, lang } = useLanguage();
  const direct = useDirectWorkspaceControls();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { show } = useToast();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const can = useCan();
  const { canAccessPath, canAccessModule } = useOrganizationModules();
  const { effectiveSettings } = useSettings();
  const canRead = !!user?.id && can('accounts.view') && !branchScope.loading;
  const unlimitedHistory = can('history.unlimited');
  const balanceScope = useMemo(() => ({userId: user?.id, branchIds: branchScope.selectedBranchIds, canRead, unlimitedHistory}), [user?.id, branchScope.selectedBranchIds, canRead, unlimitedHistory]);
  const [balanceState, setBalanceState] = useState<{scope: typeof balanceScope; byBranch: Map<string, Map<string, number>>; failed: Set<string>} | null>(null);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ChartOfAccount | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [showOrgSync, setShowOrgSync] = useState(false);
  const [form, setForm] = useState({ code: '', name: '', name_en: '', account_type: 'asset' as AccountType, is_active: true });

  const effectiveBranchFilter = branchFilter;
  const reviewOrganizationId = branchScope.branches.find(branch => branch.id === branchScope.actionBranchId)?.organization_id ?? '';
  const currency = effectiveSettings(effectiveBranchFilter)?.currency || 'EGP';
  const isAr = lang === 'ar';
  const canManage = can('accounts.manage');
  const { rows: loadedItems, loading, error, total, hasMore, loadMore, loadingMore, refresh: reloadAccounts } = usePaginatedRows<ChartOfAccount>({
    table: 'chart_of_accounts',
    select: '*',
    order: { column: 'code', ascending: true },
    branch_ids: branchScope.selectedBranchIds,
    pageSize: 100,
    enabled: canRead && branchScope.selectedBranchIds.length > 0,
  });

  const items = canRead ? loadedItems.filter(row => branchScope.selectedBranchIds.includes(row.branch_id)) : [];
  const currentBalances = balanceState?.scope === balanceScope ? balanceState : null;

  useEffect(() => {
    if (!balanceScope.canRead || balanceScope.branchIds.length === 0) {
      setBalanceState(null);
      return;
    }
    let alive = true;
    const toDate = new Date().toISOString().slice(0, 10);
    // The RPC returns the authoritative balance per branch and account code.
    // Keep that provenance: chart rows are individual accounts, not combined
    // totals across unrelated branches with the same code.
    void Promise.all(balanceScope.branchIds.map(async branchId => {
      try {
        const result = await api.accounting.getTrialBalance({p_branch_id: branchId, p_to_date: toDate});
        if (result.error || !Array.isArray(result.data)) return {branchId, balances: null};
        const balances = new Map<string, number>();
        for (const row of result.data as TrialBalanceRow[]) {
          if (row.balance != null && Number.isFinite(Number(row.balance))) balances.set(row.code, Number(row.balance));
        }
        return {branchId, balances};
      } catch { return {branchId, balances: null}; }
    })).then(results => {
      if (!alive) return;
      const byBranch = new Map<string, Map<string, number>>();
      const failed = new Set<string>();
      for (const result of results) {
        if (result.balances) byBranch.set(result.branchId, result.balances);
        else failed.add(result.branchId);
      }
      setBalanceState({scope: balanceScope, byBranch, failed});
    });
    return () => { alive = false; };
  }, [balanceScope]);

  const filtered = items.filter((a) => !search || a.name.toLowerCase().includes(search.toLowerCase()) || a.name_en?.toLowerCase().includes(search.toLowerCase()) || a.code.toLowerCase().includes(search.toLowerCase()));

  const openAdd = () => { setEditing(null); setForm({ code: '', name: '', name_en: '', account_type: 'asset', is_active: true }); setModalOpen(true); };
  const openEdit = (a: ChartOfAccount) => { setEditing(a); setForm({ code: a.code, name: a.name, name_en: a.name_en || '', account_type: a.account_type, is_active: a.is_active }); setModalOpen(true); };

  const save = async () => {
    if (!form.code || !form.name) { show(t('required'), 'error'); return; }
    if (!effectiveBranchFilter) { show(t('filterByBranch'), 'error'); return; }
    const payload = {
      code: form.code.trim().toUpperCase(),
      name: form.name.trim(),
      name_en: form.name_en.trim() || null,
      account_type: form.account_type,
      is_active: form.is_active,
    };
    if (editing) {
      const { error } = await supabase.from('chart_of_accounts').update(payload).eq('id', editing.id);
      if (error) { show(error.message, 'error'); return; }
      await logAudit('update', 'chart_of_accounts', editing.id);
    } else {
      const { error } = await supabase.from('chart_of_accounts').insert({ ...payload, branch_id: effectiveBranchFilter });
      if (error) { show(error.message, 'error'); return; }
      await logAudit('create', 'chart_of_accounts');
    }
    show(t('saveSuccess'), 'success');
    setModalOpen(false);
    reloadAccounts();
  };

  const remove = async () => {
    if (!deleteId) return;
    const { error } = await supabase.from('chart_of_accounts').delete().eq('id', deleteId);
    if (error) show(error.message, 'error');
    else { show(t('deleteSuccess'), 'success'); await logAudit('delete', 'chart_of_accounts', deleteId); }
    setDeleteId(null);
    reloadAccounts();
  };

  const typeLabel = (accountType: AccountType) => {
    const found = ACCOUNT_TYPES.find((x) => x.value === accountType);
    return found ? (isAr ? { typeAsset: 'أصل', typeLiability: 'التزام', typeEquity: 'حقوق ملكية', typeIncome: 'إيراد', typeExpense: 'مصروف' }[found.labelKey] : { typeAsset: 'Asset', typeLiability: 'Liability', typeEquity: 'Equity', typeIncome: 'Income', typeExpense: 'Expense' }[found.labelKey]) : accountType;
  };

  const columns: Column<ChartOfAccount>[] = [
    { key: 'code', header: t('accountCode'), render: (a) => <span className="font-mono font-semibold text-ui-text">{a.code}</span> },
    { key: 'name', header: t('accountName'), render: (a) => (
      <div className="flex items-center gap-2">
        <span className="font-medium text-ui-text">{isAr ? a.name : (a.name_en || a.name)}</span>
        {a.is_system && <span className="text-[10px] px-1.5 py-0.5 rounded bg-gold-500/15 text-gold-600 dark:text-gold-400 font-bold">{t('systemAccount')}</span>}
      </div>
    ) },
    { key: 'account_type', header: t('accountType'), render: (a) => typeLabel(a.account_type) },
    ...(branchScope.selectedBranchIds.length > 1 ? [{ key: 'branch_id' as const, header: isAr ? 'الفرع' : 'Branch', render: (a: ChartOfAccount) => branchScope.branches.find(branch => branch.id === a.branch_id)?.name || a.branch_id }] : []),
    { key: 'balance', header: t('balance'), render: (a) => {
      const b = currentBalances?.byBranch.get(a.branch_id)?.get(a.code);
      const failed = currentBalances?.failed.has(a.branch_id);
      if (failed) return <span className="text-ui-danger">{isAr ? 'غير متاح' : 'Unavailable'}</span>;
      const rowCurrency = effectiveSettings(a.branch_id)?.currency || currency;
      return <span className={b !== undefined && b < 0 ? 'text-ui-danger' : 'text-ui-text'}>{b !== undefined ? formatCurrency(Math.abs(b), rowCurrency, lang) : '-'}</span>;
    } },
    { key: 'is_active', header: t('status'), render: (a) => <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${a.is_active ? 'bg-ui-success-soft text-ui-success dark:text-ui-success' : 'bg-ui-page-alt text-ui-subtle dark:bg-ui-page-alt dark:text-ui-subtle'}`}>{a.is_active ? t('active') : t('inactive')}</span> },
    { key: 'actions', header: t('actions'), render: (a) => (
      <div className="flex gap-1">
        {!a.is_system && canManage && (
          <>
            <button onClick={() => openEdit(a)} title={t('edit')} aria-label={t('edit')} className="ui-icon-action ui-icon-action-info"><Edit2 className="w-4 h-4" /></button>
            <button onClick={() => setDeleteId(a.id)} title={t('delete')} aria-label={t('delete')} className="ui-icon-action ui-icon-action-danger"><Trash2 className="w-4 h-4" /></button>
          </>
        )}
      </div>
    ) },
  ];

  const searchControl = (
        <div data-testid="accounts-search-panel" className={direct ? "w-56 shrink-0" : "mb-3"}>
          <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
            <DesignSearch value={search} onChange={setSearch} className="flex-1 w-full" label={t('search')} placeholder={t('search')} testId="accounts-search" />
          </div>
        </div>
  );

  return (
    <DesignSurface testId="accounts-page">
      <DesignPageHeader title={t('chartOfAccounts')} subtitle={t('accounts')}
        actions={
          <>
            {can('accounting.opening_balances.view') && canAccessModule('accounting') && canAccessPath(APP_ROUTES.openingBalances) && <Button size="sm" variant="outline" onClick={() => navigate(APP_ROUTES.openingBalances)}>
              <Coins className="w-4 h-4" /> {isAr ? 'الأرصدة الافتتاحية' : 'Opening Balances'}
            </Button>}
            {canManage && <Button size="sm" variant="outline" onClick={() => setShowOrgSync(open => !open)}
              aria-expanded={showOrgSync} aria-controls="organization-account-review-panel"
              data-testid="organization-account-sync-toggle">
              <ShieldCheck className="w-4 h-4" />
              {isAr ? 'مراجعة المزامنة المؤسسية' : 'Organization Sync Review'}
            </Button>}
            {canManage && <Button size="sm" onClick={openAdd}><Plus className="w-4 h-4" /> {t('add')}</Button>}
          </>
        } />

      {direct && <WorkspaceControls>{searchControl}</WorkspaceControls>}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard title={t('accounts')} value={String(items.length)} icon={<Landmark className="w-5 h-5" />} color="brand" />
        <StatCard title={t('typeAsset')} value={String(items.filter((a) => a.account_type === 'asset').length)} icon={<Landmark className="w-5 h-5" />} color="blue" />
        <StatCard title={t('typeLiability')} value={String(items.filter((a) => a.account_type === 'liability').length)} icon={<Landmark className="w-5 h-5" />} color="amber" />
        <StatCard title={t('typeExpense')} value={String(items.filter((a) => a.account_type === 'expense').length)} icon={<Landmark className="w-5 h-5" />} color="red" />
      </div>

      {canManage && showOrgSync && (
        <section id="organization-account-review-panel" className="mb-6">
          <OrganizationAccountSyncWorkbench key={reviewOrganizationId} initialOrganizationId={reviewOrganizationId} />
        </section>
      )}

      <DesignPanel testId="accounts-table-panel">
        {!direct && searchControl}
        <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} error={error} emptyMessage={t('noData')} />
        <DesignPagination loaded={items.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />
      </DesignPanel>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? t('edit') : t('add')}>
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label={t('accountCode')} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} disabled={!!editing?.is_system} required />
            <Select label={t('accountType')} value={form.account_type} onChange={(e) => setForm({ ...form, account_type: e.target.value as AccountType })} disabled={!!editing?.is_system}>
              {ACCOUNT_TYPES.map((at) => <option key={at.value} value={at.value}>{t(at.labelKey)}</option>)}
            </Select>
            <Input label={t('name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            <Input label={t('nameEn')} value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} />
          </div>
          <Select label={t('status')} value={form.is_active ? '1' : '0'} onChange={(e) => setForm({ ...form, is_active: e.target.value === '1' })}>
            <option value="1">{t('active')}</option>
            <option value="0">{t('inactive')}</option>
          </Select>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>{t('cancel')}</Button>
            <Button onClick={save}>{t('save')}</Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog open={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={remove} title={t('delete')} message={t('confirmDelete')} confirmLabel={t('delete')} cancelLabel={t('cancel')} />
    </DesignSurface>
  );
}
