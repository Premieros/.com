import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';
import { resolveMasterRecordBranch } from '@/lib/masterRecordScope';
import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useServerListSearch } from '@/hooks/useServerListSearch';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { useMemo, useRef, useState } from 'react';
import { Plus, Edit2, Trash2, Warehouse as WarehouseIcon, CheckCircle2, MapPin, LayoutGrid, List } from 'lucide-react';
import { supabase } from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader } from '@/components/design/DesignSurface';
import { DesignSearch } from '@/components/design/DesignSearch';
import { DesignPanel } from '@/components/design/DesignPanel';
import { DesignPagination } from '@/components/design/DesignPagination';
import { DataTable, type Column } from '@/components/DataTable';
import { StatCard } from '@/components/PageHeader';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { BranchBadge } from '@/components/BranchBadge';
import { logAudit } from '@/lib/audit';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useBranches } from '@/hooks/useBranches';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import { useGuidedWorkflow } from '@/core/guard';
import type { Warehouse, Branch } from '@/lib/types';

export function WarehousesPage() {
  const { t, lang } = useLanguage();
  const ar = lang === 'ar';
  const { show } = useToast();
  const can = useCan();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const { guidedContext, completePrerequisiteAndReturn } = useGuidedWorkflow();
  const { search, setSearch, searchTerm, submitSearch } = useServerListSearch();
  const { rows: items, loading, total, hasMore, loadMore, loadingMore, refresh: reloadWarehouses } = usePaginatedRows<Warehouse>({
    table: 'warehouses',
    select: '*, branch:branches(*), search_branch:branches()',
    order: { column: 'created_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    enabled: can('warehouses.view'),
    search: { term: searchTerm, columns: ["name","address"], relations: {"search_branch":["name"]} },
    pageSize: 100,
  });
  const { branches } = useBranches();
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const mutationLock = useRef(false);
  const [viewMode, setViewMode] = useState<'cards' | 'list'>('cards');
  const [editing, setEditing] = useState<Warehouse | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', branch_id: '', address: '', is_active: true });



  const openAdd = () => { setEditing(null); setForm({ name: '', branch_id: branchFilter || '', address: '', is_active: true }); setModalOpen(true); };
  useQuickCreateIntent({
    ready: !!branchFilter && !branchScope.loading && branchScope.selectedBranchSet.has(branchFilter),
    allowed: can('warehouses.manage'),
    blocked: modalOpen || !!deleteId || saving,
    open: openAdd,
  });
  const openEdit = (w: Warehouse) => { setEditing(w); setForm({ name: w.name, branch_id: w.branch_id || '', address: w.address || '', is_active: w.is_active }); setModalOpen(true); };

  const save = async () => {
    if (mutationLock.current || !can('warehouses.manage')) return;
    if (!form.name.trim()) { show(t('required'), 'error'); return; }
    const targetBranch = resolveMasterRecordBranch(branchScope.selectedBranchSet, form.branch_id, editing);
    if (!targetBranch || branchScope.loading) {
      show(ar ? 'الفرع المحدد غير متاح. راجع اختيار الفروع قبل الحفظ.' : 'The record branch is unavailable. Review the selected branches before saving.', 'error');
      return;
    }
    mutationLock.current = true;
    setSaving(true);
    try {
      const details = { name: form.name, address: form.address, is_active: form.is_active };
      const result = editing
        ? await supabase.from('warehouses').update(details).eq('id', editing.id).eq('branch_id', targetBranch).select('id,branch_id').maybeSingle()
        : await supabase.from('warehouses').insert({ ...details, branch_id: targetBranch }).select('id,branch_id').maybeSingle();
      if (result.error || !result.data?.id || result.data.branch_id !== targetBranch) {
        show(result.error?.message || (ar ? 'لم يتم تأكيد الحفظ. راجع السجل قبل إعادة المحاولة.' : 'Save was not confirmed. Review the record before retrying.'), 'error');
        reloadWarehouses();
        return;
      }
      await logAudit(editing ? 'update' : 'create', 'warehouses', result.data.id);
      show(t('saveSuccess'), 'success');
      setModalOpen(false);
      reloadWarehouses();
      if (!editing && guidedContext?.missingStep.key.includes('warehouse')) {
        setTimeout(() => completePrerequisiteAndReturn(), 500);
      }
    } catch {
      show(ar ? 'تعذر تأكيد الحفظ. راجع السجل قبل إعادة المحاولة.' : 'The save outcome is uncertain. Review the record before retrying.', 'error');
      reloadWarehouses();
    } finally {
      setSaving(false);
      mutationLock.current = false;
    }
  };

  const remove = async () => {
    if (!deleteId || !can('warehouses.manage') || mutationLock.current) return;
    const removedId = deleteId;
    const existing = items.find(item => item.id === removedId);
    const targetBranch = existing && resolveMasterRecordBranch(branchScope.selectedBranchSet, null, existing);
    if (!targetBranch || branchScope.loading) {
      show(ar ? 'لم يتم حذف السجل؛ راجع الفرع وأعد تحميل القائمة.' : 'No deletion was confirmed; review branch scope and refresh.', 'error');
      return;
    }
    mutationLock.current = true;
    try {
      const { data, error } = await supabase.from('warehouses').delete().eq('id', removedId).eq('branch_id', targetBranch).select('id').maybeSingle();
      if (error || data?.id !== removedId) {
        show(error?.message || (ar ? 'لم يتم تأكيد الحذف. راجع القائمة أولاً.' : 'Deletion was not confirmed. Review the list first.'), 'error');
        reloadWarehouses();
        return;
      }
      show(t('deleteSuccess'), 'success');
      await logAudit('delete', 'warehouses', removedId);
      setDeleteId(null);
      reloadWarehouses();
    } catch {
      show(ar ? 'تعذر تأكيد الحذف. راجع القائمة أولاً.' : 'The deletion outcome is uncertain. Review the list first.', 'error');
      reloadWarehouses();
    } finally {
      mutationLock.current = false;
    }
  };

  const columns: Column<Warehouse>[] = [
    { key: 'name', header: t('name'), render: (w) => <span className="font-medium text-ui-text">{w.name}</span> },
    { key: 'branch', header: t('branch'), render: (w) => <BranchBadge name={(w as Warehouse & { branch?: Branch }).branch?.name || '-'} /> },
    { key: 'address', header: t('address'), render: (w) => w.address || '-' },
    { key: 'is_active', header: t('status'), render: (w) => (
      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${w.is_active ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-page-alt text-ui-subtle dark:text-ui-subtle'}`}>
        {w.is_active ? t('active') : t('inactive')}
      </span>
    )},
    { key: 'actions', header: t('actions'), render: (w) => (
      <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
        {can('warehouses.manage') && (
          <button onClick={() => openEdit(w)} className="ui-icon-action ui-icon-action-info"><Edit2 className="w-4 h-4" /></button>
        )}
        {can('warehouses.manage') && (
          <button onClick={() => setDeleteId(w.id)} className="ui-icon-action ui-icon-action-danger"><Trash2 className="w-4 h-4" /></button>
        )}
      </div>
    )},
  ];

  const activeCount = useMemo(() => items.filter((w) => w.is_active).length, [items]);
  const inactiveCount = Math.max(0, items.length - activeCount);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((w) => {
      if (statusFilter === 'active' && !w.is_active) return false;
      if (statusFilter === 'inactive' && w.is_active) return false;
      if (!term) return true;
      const branchName = (w as Warehouse & { branch?: Branch }).branch?.name || '';
      return w.name.toLowerCase().includes(term) || (w.address || '').toLowerCase().includes(term) || branchName.toLowerCase().includes(term);
    });
  }, [items, search, statusFilter]);

  return (
    <DesignSurface testId="warehouses-page">
      <DesignPageHeader
        title={t('warehouses')}
        subtitle={ar ? 'مواقع التخزين والفروع وحالة التفعيل' : 'Storage locations, branches and site status'}
        actions={
        can('warehouses.manage') && <Button size="sm" onClick={openAdd} data-testid="warehouses-add"><Plus className="w-4 h-4" /> {t('add')}</Button>
      } />
      <section className="premier-refresh-stagger grid gap-3.5 sm:grid-cols-3">
        <StatCard
          title={ar ? 'إجمالي المستودعات' : 'Total locations'}
          value={String(items.length)}
          icon={<WarehouseIcon className="h-4 w-4" />}
          color="brand"
        />
        <StatCard
          title={ar ? 'مستودعات نشطة' : 'Active sites'}
          value={String(activeCount)}
          icon={<CheckCircle2 className="h-4 w-4" />}
          color="green"
        />
        <StatCard
          title={ar ? 'غير نشطة' : 'Inactive'}
          value={String(inactiveCount)}
          icon={<MapPin className="h-4 w-4" />}
          color="amber"
        />
      </section>
      <DesignPanel testId="warehouses-table-panel" bodyClassName="p-4 sm:p-5">
        <WorkspaceControls><div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2" role="tablist" aria-label={ar ? 'حالة المستودعات' : 'Warehouse status'}>
            {([
              { key: 'all', label: ar ? 'الكل' : 'All', count: items.length },
              { key: 'active', label: t('active'), count: activeCount },
              { key: 'inactive', label: t('inactive'), count: inactiveCount },
            ] as const).map((tab) => {
              const active = statusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.key)}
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
            <DesignSearch value={search} onChange={setSearch} onSubmitSearch={submitSearch} placeholder={t('search')} label={t('search')} testId="warehouses-search" className="min-w-0 w-full sm:w-64" />
            <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-ui-border bg-ui-page-alt p-1" role="group" aria-label={ar ? 'طريقة العرض' : 'View mode'}>
              <button type="button" onClick={() => setViewMode('cards')} aria-pressed={viewMode === 'cards'} title={ar ? 'عرض البطاقات' : 'Cards view'} className={`grid h-8 w-8 place-items-center rounded-full transition-all ${viewMode === 'cards' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}>
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => setViewMode('list')} aria-pressed={viewMode === 'list'} title={ar ? 'عرض الجدول' : 'Table view'} className={`grid h-8 w-8 place-items-center rounded-full transition-all ${viewMode === 'list' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}>
                <List className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div></WorkspaceControls>
        {viewMode === 'cards' ? (
          loading ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-36 animate-pulse rounded-[20px] border border-ui-border bg-ui-page-alt" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-[20px] border border-dashed border-ui-border bg-ui-page-alt/60 py-14 text-center text-sm text-ui-muted">
              {t('noData')}
            </div>
          ) : (
            <section className="premier-refresh-stagger grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((w) => {
                const branchName = (w as Warehouse & { branch?: Branch }).branch?.name || '-';
                return (
                  <article
                    key={w.id}
                    onClick={can('warehouses.manage') ? () => openEdit(w) : undefined}
                    className={`premier-refresh-subcard flex h-full min-w-0 flex-col justify-between overflow-hidden p-4 ${can('warehouses.manage') ? 'cursor-pointer' : ''}`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-ui-primary-soft text-ui-primary">
                            <WarehouseIcon className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="truncate text-[15px] font-bold text-ui-text">{w.name}</h3>
                            <p className="truncate text-xs text-ui-muted">{branchName}</p>
                          </div>
                        </div>
                        <Badge variant={w.is_active ? 'success' : 'default'} size="sm" className="shrink-0">
                          {w.is_active ? t('active') : t('inactive')}
                        </Badge>
                      </div>
                      <div className="mt-3.5 flex items-center gap-1.5 text-xs text-ui-muted">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-ui-subtle" />
                        <span className="truncate">{w.address || '—'}</span>
                      </div>
                    </div>
                    {can('warehouses.manage') && (
                      <div className="mt-3 flex items-center justify-end gap-1 border-t border-ui-border pt-2.5" onClick={(e) => e.stopPropagation()}>
                        <button type="button" onClick={() => openEdit(w)} className="ui-icon-action ui-icon-action-info" title={t('edit')}><Edit2 className="h-4 w-4" /></button>
                        <button type="button" onClick={() => setDeleteId(w.id)} className="ui-icon-action ui-icon-action-danger" title={t('delete')}><Trash2 className="h-4 w-4" /></button>
                      </div>
                    )}
                  </article>
                );
              })}
            </section>
          )
        ) : (
          <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} emptyMessage={t('noData')} onRowClick={can('warehouses.manage') ? openEdit : undefined} />
        )}
        <DesignPagination loaded={items.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />
      </DesignPanel>
      <Modal open={modalOpen} onClose={() => { if (!mutationLock.current) setModalOpen(false); }} closeDisabled={saving} title={editing ? t('edit') : t('add')}>
        <div className="space-y-4">
          <Input label={t('name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          {editing || branchFilter ? (
            <Input label={t('branch')} value={branches.find(b => b.id === form.branch_id)?.name || '—'} readOnly />
          ) : (
            <Select label={t('branch')} value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}>
              <option value="">--</option>
              {branches.filter(b => branchScope.selectedBranchSet.has(b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          <Input label={t('address')} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          <Select label={t('status')} value={form.is_active ? '1' : '0'} onChange={(e) => setForm({ ...form, is_active: e.target.value === '1' })}>
            <option value="1">{t('active')}</option>
            <option value="0">{t('inactive')}</option>
          </Select>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={() => setModalOpen(false)}>{t('cancel')}</Button>
            <Button onClick={save} busy={saving} disabled={saving}>{t('save')}</Button>
          </div>
        </div>
      </Modal>
      <ConfirmDialog open={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={remove} title={t('delete')} message={t('confirmDelete')} confirmLabel={t('delete')} cancelLabel={t('cancel')} />
    </DesignSurface>
  );
}
