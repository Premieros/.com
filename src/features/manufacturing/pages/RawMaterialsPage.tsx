import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useServerListSearch } from '@/hooks/useServerListSearch';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { fetchAllReportRows } from '@/features/reporting/fetchAllReportRows';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { useBranches } from '@/hooks/useBranches';
import { Plus, Edit2, Boxes, Layers, Trash2 } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { useCan } from '@/lib/permissions';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPanel, DesignPagination } from '@/components/design';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { BranchBadge } from '@/components/BranchBadge';
import { formatNumber, formatDate, formatRawMaterialQuantity, measurementUnitLabel } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import type { RawMaterial, RawMaterialInventory, RawMaterialBatch, Unit, RpcResult } from '@/lib/types';

type Tab = 'materials' | 'stock' | 'batches';

interface MaterialForm {
  id?: string;
  code: string;
  name: string;
  unit_id: string;
  category: string;
  min_stock: number;
  default_cost: number;
  description: string;
  branch_id: string;
  is_active: boolean;
}

const EMPTY_FORM: MaterialForm = {
  code: '', name: '', unit_id: '', category: '',
  min_stock: 0, default_cost: 0, description: '', branch_id: '', is_active: true,
};

export function RawMaterialsPage() {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const { show } = useToast();
  const can = useCan();
  const branchFilter = useBranchFilter();

  const [tab, setTab] = useState<Tab>('materials');
  const { search, setSearch, searchTerm, submitSearch } = useServerListSearch();
  const { rows: materials, loading: materialsLoading, error, total, hasMore, loadMore, loadingMore, refresh: reloadMaterials } = usePaginatedRows<RawMaterial>({
    table: 'raw_materials',
    select: '*',
    order: { column: 'name', ascending: true },
    branch_id: branchFilter,
    search: { term: searchTerm, columns: ["name","code","category"] },
    pageSize: 100,
    enabled: Boolean(branchFilter),
  });
  const { branches: visibleBranches, loading: branchesLoading } = useBranches();
  const branches = visibleBranches.filter(branch => branch.is_active);
  const [stockSelection, setStockSelection] = useState<{ header: string | null; branch: string } | null>(null);
  // The local read filter follows the active header on scope changes. Explicit
  // aggregate reads remain available, but only within the current directory.
  const stockBranch = stockSelection && stockSelection.header === branchFilter ? stockSelection.branch : branchFilter || '';
  const visibleBranchIds = branches.map(branch => branch.id);
  const stockScopeReady = Boolean(branchFilter) && !branchesLoading
    && visibleBranchIds.includes(branchFilter!) && (!stockBranch || visibleBranchIds.includes(stockBranch));
  const stockScope = { branch_id: stockBranch || null, branch_ids: stockBranch ? null : visibleBranchIds };
  const stockRows = usePaginatedRows<RawMaterialInventory>({
    table: 'raw_material_inventory', select: '*, raw_material:raw_materials(*), branch:branches(*)',
    order: { column: 'id', ascending: true }, ...stockScope, pageSize: 100,
    enabled: tab === 'stock' && stockScopeReady,
  });
  const batchRows = usePaginatedRows<RawMaterialBatch>({
    table: 'raw_material_batches', select: '*, raw_material:raw_materials(*), branch:branches(*)',
    createdAtIdKeyset: true, ...stockScope, pageSize: 100,
    enabled: tab === 'batches' && stockScopeReady,
  });
  const { user } = useAuth();
  useEffect(() => { setStockSelection(null); }, [branchFilter, user?.id]);
  const [unitMeta, setUnitMeta] = useState<{ actor: string | undefined; rows: Unit[]; error: string | null; loading: boolean }>({ actor: undefined, rows: [], error: null, loading: true });
  useEffect(() => {
    let current = true;
    const actor = user?.id;
    setUnitMeta({ actor, rows: [], error: null, loading: Boolean(actor) });
    if (actor) void fetchAllReportRows<Unit>(
      supabase.from('measurement_units').select('*').eq('is_active', true).order('name').order('id'), 200,
    ).then(rows => { if (current) setUnitMeta({ actor, rows, error: null, loading: false }); })
      .catch(reason => { if (current) setUnitMeta({ actor, rows: [], error: userFacingErrorMessage(reason), loading: false }); });
    return () => { current = false; };
  }, [user?.id]);
  const units = unitMeta.actor === user?.id ? unitMeta.rows : [];
  const unitError = unitMeta.actor === user?.id ? unitMeta.error : null;
  const unitsLoading = unitMeta.actor !== user?.id || unitMeta.loading;

  const [form, setForm] = useState<MaterialForm>(EMPTY_FORM);
  const [modalOpen, setModalOpen] = useState(false);
  const [approvalPrice, setApprovalPrice] = useState('');
  const [approvalNote, setApprovalNote] = useState('');
  const [approvingPrice, setApprovingPrice] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<RawMaterialInventory | null>(null);
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const branchLabel = (id: string | null | undefined) => branches.find((br) => br.id === id)?.name || '-';
  const unitForId = (id: string | null | undefined) => units.find((u) => u.id === id);
  const unitForMaterial = (material: RawMaterial | null | undefined) => unitForId(material?.unit_id);
  const unitLabel = (id: string | null | undefined) => {
    const unit = unitForId(id);
    return unit ? (measurementUnitLabel(unit) || unit.name) : '-';
  };

  const filteredMaterials = materials.filter((m) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return m.name.toLowerCase().includes(q) || (m.code || '').toLowerCase().includes(q) || (m.category || '').toLowerCase().includes(q);
  });

  const openAdd = () => { setForm({ ...EMPTY_FORM, branch_id: branchFilter || '' }); setModalOpen(true); };
  const openEdit = (m: RawMaterial) => {
    // Never prefill an approval with possibly stale catalog reference cost.
    // A new published price requires deliberate entry (including explicit 0).
    setApprovalPrice('');
    setApprovalNote('');
    setForm({
      id: m.id, code: m.code, name: m.name, unit_id: m.unit_id || '',
      category: m.category || '', min_stock: Number(m.min_stock),
      default_cost: Number(m.default_cost), description: m.description || '',
      branch_id: m.branch_id || branchFilter || '', is_active: m.is_active,
    });
    setModalOpen(true);
  };

  const save = async () => {
    if (!form.name.trim() || !form.code.trim()) {
      show(isAr ? 'أدخل اسم الخامة وكودها قبل الحفظ.' : 'Enter the raw material name and code before saving.', 'error');
      return;
    }
    if (!form.id && !form.unit_id) {
      show(isAr ? 'وحدة قياس الخامة مطلوبة عند الإنشاء' : 'Raw-material measurement unit is required on creation', 'error');
      return;
    }
    const commonPayload = {
      code: form.code.trim(),
      name: form.name.trim(),
      category: form.category.trim() || null,
      min_stock: form.min_stock,
      default_cost: form.default_cost,
      description: form.description.trim() || null,
      branch_id: form.branch_id || branchFilter || null,
      is_active: form.is_active,
    };
    if (form.id) {
      const { error } = await supabase.from('raw_materials').update(commonPayload).eq('id', form.id);
      if (error) { show(error.message, 'error'); return; }
      await logAudit('update', 'raw_materials', form.id);
      show(t('saveSuccess'), 'success');
    } else {
      const { data, error } = await api.catalog.createRawMaterial({
        p_code: commonPayload.code,
        p_name: commonPayload.name,
        p_unit_id: form.unit_id,
        p_branch_id: commonPayload.branch_id,
        p_category: commonPayload.category,
        p_min_stock: commonPayload.min_stock,
        p_default_cost: commonPayload.default_cost,
        p_description: commonPayload.description,
        p_is_active: commonPayload.is_active,
      });
      if (error || !data || data.success === false) { show(error?.message || data?.error || 'error', 'error'); return; }
      show(t('saveSuccess'), 'success');
    }
    setModalOpen(false);
    reloadMaterials();
  };

  const approveMaterialPrice = async () => {
    if (!form.id || !form.branch_id || approvingPrice || !can('raw_materials.manage')) return;
    const raw = approvalPrice.trim();
    // Blank/invalid input must NEVER become an approved zero by coercion.
    if (!raw || !/^(?:\\d+)(?:\\.\\d{1,6})?$/.test(raw)) {
      show(isAr ? 'أدخل سعرًا صالحًا، ويمكن اعتماد 0 صراحةً' : 'Enter a valid price; explicit zero is allowed', 'error');
      return;
    }
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) return;
    setApprovingPrice(true);
    try {
      const { data, error } = await api.costing.setRawMaterialPrice({
        p_raw_material_id: form.id,
        p_branch_id: form.branch_id,
        p_unit_cost: amount,
        p_note: approvalNote.trim() || null,
      });
      if (error || !data?.success) {
        show(error?.message || data?.error || t('error'), 'error');
        return;
      }
      setForm(prev => ({ ...prev, default_cost: amount }));
      setApprovalNote('');
      reloadMaterials();
      show(isAr ? `تم اعتماد السعر ${formatNumber(amount,2)} وحفظه في سجل الأسعار` : `Approved price ${formatNumber(amount,2)} saved to price history`, 'success');
    } finally {
      setApprovingPrice(false);
    }
  };

  const remove = async () => {
    if (!deleteId || !can('raw_materials.manage')) return;
    const id = deleteId;
    const { error } = await supabase.from('raw_materials').delete().eq('id', id);
    if (error?.code === '23503') {
      // Referenced records cannot be erased: archive from operational selection
      // while retaining historical orders, stock movements and audit trails.
      const { error: archiveError } = await supabase.from('raw_materials')
        .update({ is_active: false }).eq('id', id);
      if (archiveError) {
        show(archiveError.message, 'error');
      } else {
        show(isAr ? 'الصنف مرتبط بعمليات سابقة؛ تم تعطيله مع الاحتفاظ بسجلاته.' : 'Used in historical records; deactivated instead of deleting.', 'success');
        await logAudit('update', 'raw_materials', id, { is_active: false, reason: 'referenced_record_archived' });
      }
    } else if (error) {
      show(error.message, 'error');
    } else {
      show(t('deleteSuccess'), 'success');
      await logAudit('delete', 'raw_materials', id);
    }
    setDeleteId(null);
    
    reloadMaterials();
  }

  const openAdjust = (inv: RawMaterialInventory) => {
    setAdjustTarget(inv);
    setAdjustQty(String(inv.quantity));
    setAdjustReason('');
  };

  const saveAdjust = async () => {
    if (!adjustTarget) return;
    const enteredQuantity = adjustQty.trim();
    const quantity = Number(enteredQuantity);
    if (!enteredQuantity || !Number.isFinite(quantity)) {
      show(isAr ? 'أدخل كمية فعلية صحيحة؛ الصفر مسموح عند إدخاله صراحة.' : 'Enter a valid actual quantity; explicit zero is allowed.', 'error');
      return;
    }
    const { data, error } = await api.inventory.adjustRawStock({
      p_raw_material_id: adjustTarget.raw_material_id,
      p_branch_id: adjustTarget.branch_id,
      p_new_quantity: quantity,
      p_reason: adjustReason || null,
    });
    if (error) { show(error.message, 'error'); return; }
    const result = data as RpcResult | null;
    if (!result?.success) { show(result?.detail || result?.error || t('error'), 'error'); return; }
    await logAudit('update', 'raw_material_inventory', adjustTarget.id, { from: adjustTarget.quantity, to: quantity });
    show(t('saveSuccess'), 'success');
    setAdjustTarget(null);
    void stockRows.refresh();
  };

  const materialColumns: Column<RawMaterial>[] = [
    { key: 'name', header: t('materialName'), render: (m) => (
      <div className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-lg bg-ui-success-soft flex items-center justify-center text-xs font-bold text-ui-success dark:text-ui-success">{m.name[0]}</div>
        <div><p className="font-medium text-ui-text">{m.name}</p><p className="text-xs text-ui-subtle">{m.code || ''}{m.code ? ' · ' : ''}{unitLabel(m.unit_id)}</p></div>
      </div>
    )},
    { key: 'unit', header: isAr ? 'وحدة القياس' : 'Measurement unit', render: (m) => unitLabel(m.unit_id) },
    { key: 'category', header: t('category'), render: (m) => m.category || '-' },
    { key: 'branch', header: t('branch'), render: (m) => <BranchBadge name={branchLabel(m.branch_id)} /> },
    { key: 'min_stock', header: t('minStock'), render: (m) => formatRawMaterialQuantity(Number(m.min_stock), unitForMaterial(m), { lang }) },
    { key: 'default_cost', header: t('defaultCost'), render: (m) => formatNumber(Number(m.default_cost), 2) },
    { key: 'is_active', header: t('status'), render: (m) => <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${m.is_active ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-page-alt text-ui-subtle dark:text-ui-subtle'}`}>{m.is_active ? t('active') : t('inactive')}</span> },
    { key: 'actions', header: t('actions'), render: (m) => <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
      {can('raw_materials.manage') && <button onClick={() => openEdit(m)} className="p-1.5 rounded-md hover:bg-ui-info-soft text-ui-info" title={t('edit')}><Edit2 className="w-4 h-4" /></button>}
      {can('raw_materials.manage') && <button onClick={() => setDeleteId(m.id)} className="p-1.5 rounded-md hover:bg-ui-danger-soft text-ui-danger" title={t('delete')}><Trash2 className="w-4 h-4" /></button>}
    </div> },
  ];

  const stockColumns: Column<RawMaterialInventory>[] = [
    { key: 'material', header: t('rawMaterial'), render: (i) => <div><p>{i.raw_material?.name || '-'}</p><p className="text-xs text-ui-subtle">{unitLabel(i.raw_material?.unit_id)}</p></div> },
    { key: 'branch', header: t('branch'), render: (i) => branchLabel(i.branch_id) },
    { key: 'quantity', header: t('quantity'), render: (i) => <span className={`font-semibold ${Number(i.quantity) < Number(i.min_stock) ? 'text-ui-danger' : 'text-ui-text'}`}>{formatRawMaterialQuantity(Number(i.quantity), unitForMaterial(i.raw_material), { lang })}</span> },
    { key: 'avg_cost', header: isAr ? 'متوسط الدفعات التاريخي' : 'Historical batch average', render: (i) => formatNumber(Number(i.avg_cost), 2) },
    { key: 'actions', header: t('actions'), render: (i) => <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>{can('raw_materials.manage') && <button onClick={() => openAdjust(i)} className="p-1.5 rounded-md hover:bg-ui-info-soft text-ui-info" title={t('adjustRawStock')}><Edit2 className="w-4 h-4" /></button>}</div> },
  ];

  const batchColumns: Column<RawMaterialBatch>[] = [
    { key: 'material', header: t('rawMaterial'), render: (b) => <div><p>{b.raw_material?.name || '-'}</p><p className="text-xs text-ui-subtle">{unitLabel(b.raw_material?.unit_id)}</p></div> },
    { key: 'branch', header: t('branch'), render: (b) => branchLabel(b.branch_id) },
    { key: 'batch_number', header: t('batchNumber'), render: (b) => b.batch_number || '-' },
    { key: 'quantity', header: t('quantity'), render: (b) => formatRawMaterialQuantity(Number(b.quantity), unitForMaterial(b.raw_material), { lang }) },
    { key: 'unit_cost', header: t('unitCost'), render: (b) => formatNumber(Number(b.unit_cost), 2) },
    { key: 'expiry_date', header: t('expiryDate'), render: (b) => b.expiry_date ? formatDate(b.expiry_date, lang) : '-' },
    { key: 'source_type', header: t('sourceType'), render: (b) => b.source_type },
  ];

  const tabs: { key: Tab; label: string; icon: React.ReactNode }[] = [
    { key: 'materials', label: t('rawMaterials'), icon: <Boxes className="w-4 h-4" /> },
    { key: 'stock', label: t('stockByBranch'), icon: <Layers className="w-4 h-4" /> },
    { key: 'batches', label: t('batches'), icon: <Layers className="w-4 h-4" /> },
  ];

  return (
    <DesignSurface testId="raw-materials-page">
      <DesignPageHeader title={t('rawMaterials')} subtitle={isAr ? 'وحدة القياس تحدد عند إنشاء الخامة وتبقى ثابتة بعد ذلك' : 'Measurement unit is selected when the raw material is created and remains fixed afterwards'} actions={can('raw_materials.manage') ? <Button size="sm" onClick={openAdd}><Plus className="w-4 h-4" /> {t('addRawMaterial')}</Button> : undefined} />

      <div className="flex flex-wrap gap-2 mb-4">{tabs.map((tb) => <button key={tb.key} onClick={() => setTab(tb.key)} className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all duration-200 ${tab === tb.key ? 'bg-ui-primary text-ui-primary-fg shadow-lg shadow-ui-primary/25 scale-[1.02]' : 'liquid-glass text-ui-text hover:border-ui-primary/40 hover:bg-ui-surface/90'}`}>{tb.icon}{tb.label}</button>)}</div>

      {tab !== 'materials' && <DesignPanel testId="raw-materials-branch-panel"><div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center"><Select value={stockBranch} onChange={(e) => setStockSelection({ header: branchFilter, branch: e.target.value })} label={t('branch')} className="sm:w-64"><option value="">{t('all')} - {t('branches')}</option>{branches.map((br) => <option key={br.id} value={br.id}>{br.name}</option>)}</Select></div></DesignPanel>}
      {tab === 'materials' && <WorkspaceControls><div data-testid="raw-materials-search-panel"><DesignSearch value={search} onChange={setSearch} onSubmitSearch={submitSearch} label={t('search')} placeholder={t('search')} testId="raw-materials-search" /></div></WorkspaceControls>}

      <DesignPanel testId="raw-materials-table-panel">
        {unitError && <p role="alert" className="text-sm text-ui-danger">{unitError}</p>}
        {tab === 'materials' && <><DataTable renderDesktopTable={renderPremierDesktopTable} columns={materialColumns} data={filteredMaterials} loading={materialsLoading} error={error} emptyMessage={t('noData')} /><DesignPagination loaded={materials.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} /></>}
        {tab === 'stock' && <><DataTable renderDesktopTable={renderPremierDesktopTable} columns={stockColumns} data={stockRows.rows} loading={stockRows.loading || branchesLoading} error={stockRows.error} emptyMessage={t('noData')} />{stockRows.error && <Button variant="secondary" onClick={() => void stockRows.refresh()}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>}<DesignPagination loaded={stockRows.rows.length} total={stockRows.total} hasMore={stockRows.hasMore} loadingMore={stockRows.loadingMore} onLoadMore={stockRows.loadMore} /></>}
        {tab === 'batches' && <><DataTable renderDesktopTable={renderPremierDesktopTable} columns={batchColumns} data={batchRows.rows} loading={batchRows.loading || branchesLoading} error={batchRows.error} emptyMessage={t('noData')} />{batchRows.error && <Button variant="secondary" onClick={() => void batchRows.refresh()}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>}<DesignPagination loaded={batchRows.rows.length} total={batchRows.total} hasMore={batchRows.hasMore} loadingMore={batchRows.loadingMore} onLoadMore={batchRows.loadMore} /></>}
      </DesignPanel>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={form.id ? t('editRawMaterial') : t('addRawMaterial')} size="lg">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {unitError && <p role="alert" className="sm:col-span-2 text-sm text-ui-danger">{unitError}</p>}
          <Input label={t('materialName')} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Input label={t('code')} required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="RM-001" />
          {form.id ? (
            <div data-testid="raw-material-measurement-unit-locked"><label className="block text-sm font-medium text-ui-muted mb-1">{isAr ? 'وحدة القياس' : 'Measurement unit'}</label><div className="min-h-11 flex items-center rounded-lg border border-ui-border bg-ui-page-alt px-3 text-sm font-semibold text-ui-text">{form.unit_id ? unitLabel(form.unit_id) : (isAr ? 'لم تُحدد وحدة القياس' : 'Measurement unit not assigned')}<span className="ms-2 text-xs font-normal text-ui-subtle">{isAr ? 'ثابتة' : 'locked'}</span></div></div>
          ) : (
            <Select disabled={unitsLoading || !!unitError} data-testid="raw-material-measurement-unit-create" label={isAr ? 'وحدة القياس' : 'Measurement unit'} value={form.unit_id} onChange={(e) => setForm({ ...form, unit_id: e.target.value })} required>
              <option value="">{isAr ? 'اختر وحدة القياس' : 'Select measurement unit'}</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.symbol || u.code})</option>)}
            </Select>
          )}
          {form.id && !form.unit_id && (
            <p data-testid="raw-material-measurement-unit-missing" role="status" className="sm:col-span-2 text-sm text-ui-muted">
              {isAr ? 'هذه الخامة بلا وحدة قياس مسجلة. لا يمكن شراؤها حاليًا؛ يلزم مراجعة وحدة القياس والحركات السابقة قبل تعيينها دون تغيير الكميات المسجلة.' : 'This material has no recorded measurement unit. Purchases are unavailable; the unit and historical movements must be reviewed before assigning a unit without changing recorded quantities.'}
            </p>
          )}
          <Input label={t('category')} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          {branchFilter ? <div><label className="block text-sm font-medium text-ui-muted mb-1">{t('branch')}</label><div className="min-h-11 flex items-center"><BranchBadge name={branchLabel(form.branch_id || branchFilter)} /></div></div> : <Select label={t('branch')} value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}><option value="">--</option>{branches.map((br) => <option key={br.id} value={br.id}>{br.name}</option>)}</Select>}
          <Input label={`${t('minStock')} (${unitLabel(form.unit_id)})`} type="number" step="0.0001" value={form.min_stock} onChange={(e) => setForm({ ...form, min_stock: parseFloat(e.target.value) || 0 })} />
          <Input label={isAr ? 'التكلفة المرجعية بالكتالوج (ليست السعر المعتمد)' : 'Catalog reference cost (not approved price)'} type="number" step="0.01" value={form.default_cost} onChange={(e) => setForm({ ...form, default_cost: parseFloat(e.target.value) || 0 })} />
           {form.id && can('raw_materials.manage') && <div className="sm:col-span-2 space-y-3 rounded-xl border border-ui-border p-4" data-testid="raw-material-approved-price-panel">
             <p className="font-semibold text-ui-text">{isAr ? 'اعتماد سعر التكلفة' : 'Approve material cost price'}</p>
             <p className="text-xs text-ui-subtle">{isAr ? 'هذا الإجراء منفصل عن حفظ بيانات الخامة. آخر سعر معتمد هو المستخدم للتكلفة، والصفر سعر معتمد صالح.' : 'This action is separate from saving the material. The latest approved price drives costing; zero is valid.'}</p>
             <Input label={isAr ? 'السعر المطلوب اعتماده (يمكن إدخال 0)' : 'Price to approve (zero allowed)'} type="text" value={approvalPrice} onChange={(e) => setApprovalPrice(e.target.value)} />
             <Input label={isAr ? 'سبب اعتماد السعر (اختياري)' : 'Approval note (optional)'} value={approvalNote} onChange={(e) => setApprovalNote(e.target.value)} />
             <Button onClick={() => void approveMaterialPrice()} disabled={approvingPrice}>{approvingPrice ? (isAr ? 'جارٍ الاعتماد…' : 'Approving…') : (isAr ? 'اعتماد السعر وحفظه في السجل' : 'Approve price and record history')}</Button>
           </div>}
          <div className="sm:col-span-2"><Input label={t('description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <label className="flex items-center gap-2 text-sm text-ui-muted"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="w-4 h-4 rounded border-ui-border text-brand-600 focus:ring-brand-500" />{t('active')}</label>
        </div>
        <div className="flex justify-end gap-2 mt-6"><Button variant="secondary" onClick={() => setModalOpen(false)}>{t('cancel')}</Button><Button onClick={save}>{t('save')}</Button></div>
      </Modal>

      <Modal open={!!adjustTarget} onClose={() => setAdjustTarget(null)} title={t('adjustRawStock')} size="sm">
        {adjustTarget && <div className="space-y-4"><div><p className="text-sm text-ui-subtle">{t('rawMaterial')}</p><p className="font-medium text-ui-text">{adjustTarget.raw_material?.name} <span className="text-xs text-ui-subtle">({unitLabel(adjustTarget.raw_material?.unit_id)})</span></p></div><div><p className="text-sm text-ui-subtle">{t('branch')}</p><p className="font-medium text-ui-text">{branchLabel(adjustTarget.branch_id)}</p></div><Input label={`${t('quantity')} (${unitLabel(adjustTarget.raw_material?.unit_id)})`} type="number" step="0.0001" value={adjustQty} onChange={(e) => setAdjustQty(e.target.value)} /><Input label={t('reason')} value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} placeholder={isAr ? 'مثال: جرد، تالف، تصحيح' : 'e.g. count, damaged, correction'} /><div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setAdjustTarget(null)}>{t('cancel')}</Button><Button onClick={saveAdjust}>{t('save')}</Button></div></div>}
      </Modal>

      <ConfirmDialog open={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={remove} title={t('delete')} message={t('confirmDelete')} confirmLabel={t('delete')} cancelLabel={t('cancel')} />
    </DesignSurface>
  );
}