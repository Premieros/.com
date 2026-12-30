import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';
import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useMovementActors } from '@/hooks/useMovementActors';
import { useServerListSearch } from '@/hooks/useServerListSearch';
import { InventoryRegisterTools } from '../components/InventoryRegisterTools';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCheck, Plus, Eye, Send, CheckCircle2, XCircle, CheckCheck, Trash2, Download, Upload } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/Toast';
import { useCan } from '@/lib/permissions';
import { useBranchScope } from '@/lib/branchScope';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPanel, DesignPagination } from '@/components/design';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { formatNumber, formatRegisterDateTime } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { requireSuccessfulMutation, requireCountedQuantity } from '@/lib/operationalWriteGuards';
import { exportToExcelAdvanced, importFromExcel } from '@/lib/excel';
import { fetchAllReportRows } from '@/features/reporting/fetchAllReportRows';
import { resolveStockCountWarehouse, appendAllStockCountMaterials, type StockCountWarehouse } from '../utils/stockCountDraftScope';
import { loadStockCountExcelSnapshot } from '../services/stockCountExcelSnapshot';
import { buildStockCountExcelRows, parseStockCountExcelRows, stockCountExcelColumns } from '../utils/stockCountExcel';
import { ImageReviewDialog } from '@/components/ocr/ImageReviewDialog';
import { stockCountImageCatalog,buildStockCountImageDraft } from '../utils/stockCountImageReview';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import type { StockCount, StockCountItem, Branch, Product, RawMaterial } from '@/lib/types';

interface EditLine {
  item_kind: 'raw_material' | 'product';
  item_id: string;
  counted_quantity: string;
  reason: string;
}

type CreateLine = { item_id: string; counted_quantity: string; reason: string };
type StockCountItemWithCost = StockCountItem & { unit_cost?: number | string | null };

export function StockCountsPage() {
  const { t, lang } = useLanguage();
  const { user, session } = useAuth();
  const isAr = lang === 'ar';
  const { show } = useToast();
  const can = useCan();
  const branchScope = useBranchScope();
  const history = useHistoryAccess();

  const { search, setSearch, searchTerm, submitSearch } = useServerListSearch();
  const { rows: counts, loading, error, total, hasMore, loadMore, loadingMore, refresh: reloadCounts } = usePaginatedRows<StockCount>({
    table: 'stock_counts',
    select: '*, branch:branches(*), warehouse:warehouses!stock_counts_warehouse_id_fkey(*), items:stock_count_items(*, product:products(*), raw_material:raw_materials(*)), created_user:users!stock_counts_created_by_fkey(id, full_name, email), search_branch:branches(), search_warehouse:warehouses!stock_counts_warehouse_id_fkey()',
    order: { column: 'created_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    or: history.minIso ? `created_at.gte.${history.minIso},status.in.(draft,submitted,approved)` : undefined,
    search: { term: searchTerm, columns: ["count_number"], relations: {"search_branch":["name"],"search_warehouse":["name"]} },
    pageSize: 100,
  });

  const [branches, setBranches] = useState<Branch[]>([]);
  const [warehouses, setWarehouses] = useState<StockCountWarehouse[]>([]);
  const [metaReadyScope, setMetaReadyScope] = useState<string | null>(null);
  const [metaFailedScope, setMetaFailedScope] = useState<string | null>(null);
  const metaRequest = useRef(0);
  const metaScope = branchScope.selectedBranchIds.slice().sort().join(',');
  const metaScopeRef = useRef(metaScope);
  metaScopeRef.current = metaScope;
  const metaReady = !!metaScope && !branchScope.loading && metaReadyScope === metaScope;
  const [products, setProducts] = useState<Product[]>([]);
  const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [branchId, setBranchId] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ branch_id: '', warehouse_id: '', count_type: 'cycle', notes: '' });
  const [formItems, setFormItems] = useState<CreateLine[]>([{ item_id: '', counted_quantity: '', reason: '' }]);

  const [viewTarget, setViewTarget] = useState<StockCount | null>(null);
  const [editTarget, setEditTarget] = useState<StockCount | null>(null);
  const mutationLock = useRef(false);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [editLines, setEditLines] = useState<EditLine[]>([]);
  const [confirmTarget, setConfirmTarget] = useState<{ count: StockCount; action: 'submit' | 'approve' | 'reject' | 'apply' } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const countExcelInputRef = useRef<HTMLInputElement>(null);
  const [excelBusy, setExcelBusy] = useState(false);
  const excelScopeRef = useRef({ branchId: form.branch_id, warehouseId: form.warehouse_id });
  excelScopeRef.current = { branchId: form.branch_id, warehouseId: form.warehouse_id };

  const statusOptions = [
    { key: 'draft', label: t('countStatusDraft') },
    { key: 'submitted', label: t('countStatusSubmitted') },
    { key: 'approved', label: t('countStatusApproved') },
    { key: 'applied', label: t('countStatusApplied') },
    { key: 'rejected', label: t('countStatusRejected') },
  ];
  const typeOptions = [
    { key: 'full', label: t('countFull') },
    { key: 'partial', label: t('countPartial') },
    { key: 'cycle', label: t('countCycle') },
  ];

  const visibleBranches = metaReady ? branches.filter((b) => b.is_active && branchScope.selectedBranchSet.has(b.id)) : [];
  const formWarehouses = metaReady && visibleBranches.some(b => b.id === form.branch_id)
    ? warehouses.filter(w => w.is_active === true && w.branch_id === form.branch_id) : [];
  const formRawMaterials = metaReady && visibleBranches.some(b => b.id === form.branch_id)
    ? rawMaterials.filter(r => r.is_active && r.branch_id === form.branch_id) : [];
  const createScopeAllowed = createOpen && metaReady && !branchScope.loading && can('inventory.count.create')
    && branchScope.selectedBranchSet.has(form.branch_id)
    && formWarehouses.some(w => w.id === form.warehouse_id && w.branch_id === form.branch_id);
  const imageScopeAllowed = createScopeAllowed && !mutationBusy && !excelBusy;
  const countImageCatalog=stockCountImageCatalog(formRawMaterials,form.branch_id);
  const missingImageUnits = formRawMaterials.length - countImageCatalog.length;
  const materialScopeKey = formRawMaterials.map(r => r.id).join(',');
  // Same IDs are not the same draft after close/reopen, A→B→A or a new session.
  const draftLifecycle = useMemo(() => ({ createOpen, createScopeAllowed, metaScope, actionBranchId: branchScope.actionBranchId,
    branchId: form.branch_id, warehouseId: form.warehouse_id, countType: form.count_type, materialScopeKey, actorId: user?.id, session }),
  [createOpen, createScopeAllowed, metaScope, branchScope.actionBranchId,
    form.branch_id, form.warehouse_id, form.count_type, materialScopeKey, user?.id, session]);
  const draftLifecycleRef = useRef<object | null>(null);
  const [imageLifecycleKey, setImageLifecycleKey] = useState(0);
  const excelOperationRef = useRef<{ lifecycle: object } | null>(null);
  const liveImageScopeRef = useRef(imageScopeAllowed);
  liveImageScopeRef.current = imageScopeAllowed;
  const liveFormItemsRef = useRef(formItems);
  liveFormItemsRef.current = formItems;
  useLayoutEffect(() => {
    draftLifecycleRef.current = draftLifecycle;
    setImageLifecycleKey(key => key + 1);
    setExcelBusy(false);
    return () => {
      draftLifecycleRef.current = null;
      excelOperationRef.current = null;
    };
  }, [draftLifecycle]);
  const beginExcelOperation = () => {
    if (!createScopeAllowed || draftLifecycleRef.current !== draftLifecycle || excelOperationRef.current || mutationLock.current) return null;
    const operation = { lifecycle: draftLifecycle };
    excelOperationRef.current = operation;
    setExcelBusy(true);
    return operation;
  };
  const isExcelOperationCurrent = (operation: { lifecycle: object }) =>
    excelOperationRef.current === operation && draftLifecycleRef.current === operation.lifecycle;
  const finishExcelOperation = (operation: { lifecycle: object }) => {
    if (excelOperationRef.current !== operation) return;
    excelOperationRef.current = null;
    setExcelBusy(false);
  };

  const editProducts = editTarget ? products.filter((p) => p.branch_id === editTarget.branch_id) : [];
  const editRawMaterials = editTarget ? rawMaterials.filter((r) => r.branch_id === editTarget.branch_id) : [];

  async function loadMeta() {
    const request = ++metaRequest.current;
    const scope = metaScope;
    const ids = [...branchScope.selectedBranchIds];
    setMetaReadyScope(null);
    setMetaFailedScope(null);
    if (branchScope.loading || !scope || !ids.length) return;
    try {
      // A global first page can silently omit a smaller branch's materials. Read
      // every page of the selected authorized branches, with stable ordering.
      const [br, wh, pr, rm] = await Promise.all([
        fetchAllReportRows<Branch>(supabase.from('branches').select('*').in('id', ids).eq('is_active', true).order('name').order('id'), 500),
        fetchAllReportRows<StockCountWarehouse>(supabase.from('warehouses').select('*').in('branch_id', ids).eq('is_active', true).order('name').order('id'), 500),
        fetchAllReportRows<Product>(supabase.from('products').select('*').in('branch_id', ids).eq('is_active', true).order('name').order('id'), 500),
        fetchAllReportRows<RawMaterial>(supabase.from('raw_materials').select('*, unit:measurement_units!raw_materials_unit_id_fkey(*)').in('branch_id', ids).eq('is_active', true).order('name').order('id'), 500),
      ]);
      if (request !== metaRequest.current || scope !== metaScopeRef.current) return;
      const allowed = new Set(ids);
      setBranches(br.filter(b => allowed.has(b.id) && b.is_active));
      setWarehouses(wh.filter(w => !!w.branch_id && allowed.has(w.branch_id) && w.is_active));
      setProducts(pr.filter(p => !!p.branch_id && allowed.has(p.branch_id) && p.is_active));
      setRawMaterials(rm.filter(r => !!r.branch_id && allowed.has(r.branch_id) && r.is_active));
      setMetaReadyScope(scope);
    } catch {
      if (request !== metaRequest.current || scope !== metaScopeRef.current) return;
      setBranches([]); setWarehouses([]); setProducts([]); setRawMaterials([]);
      setMetaFailedScope(scope);
    }
  }
  useEffect(() => { void loadMeta(); return () => { ++metaRequest.current; }; }, [metaScope, branchScope.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!createOpen || !metaReady) return;
    const nextBranchId = visibleBranches.some(b => b.id === form.branch_id) ? form.branch_id
      : visibleBranches.some(b => b.id === branchScope.actionBranchId) ? branchScope.actionBranchId!
        : visibleBranches.length === 1 ? visibleBranches[0].id : '';
    const nextWarehouseId = resolveStockCountWarehouse(warehouses, nextBranchId, nextBranchId === form.branch_id ? form.warehouse_id : '');
    if (nextBranchId === form.branch_id && nextWarehouseId === form.warehouse_id) return;
    setForm(current => ({ ...current, branch_id: nextBranchId, warehouse_id: nextWarehouseId }));
    if (formItems.some(line => line.item_id || line.counted_quantity.trim() || line.reason.trim())) {
      show(isAr ? 'تغير فرع أو مخزن الجرد؛ أُزيلت مسودة النطاق السابق لتجنب خلط الكميات.' : 'The count scope changed; the previous draft was cleared to avoid mixing quantities.', 'warning');
    }
    setFormItems([{ item_id: '', counted_quantity: '', reason: '' }]);
  }, [createOpen, metaReady, metaScope, branchScope.actionBranchId, form.branch_id, form.warehouse_id, branches, warehouses]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (createScopeAllowed && form.count_type === 'full') {
      setFormItems(previous => appendAllStockCountMaterials(previous, formRawMaterials.map(r => r.id)));
    }
  }, [createScopeAllowed, form.count_type, form.branch_id, form.warehouse_id, materialScopeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = counts.filter((c) => {
    if (statusFilter !== 'all' && c.status !== statusFilter) return false;
    if (branchId && c.branch_id !== branchId) return false;
    if (!search) return true;
    const q = search.toLowerCase();
    return (c.count_number || '').toLowerCase().includes(q)
      || (c.branch?.name || '').toLowerCase().includes(q)
      || (c.warehouse?.name || '').toLowerCase().includes(q);
  });

  const resetCreateLines = () => setFormItems([{ item_id: '', counted_quantity: '', reason: '' }]);

  const openCreate = () => {
    if (!metaReady || !can('inventory.count.create')) return;
    const defaultBranchId = visibleBranches.some(b => b.id === branchScope.actionBranchId) ? branchScope.actionBranchId!
      : visibleBranches.length === 1 ? visibleBranches[0].id : '';
    setForm({ branch_id: defaultBranchId, warehouse_id: resolveStockCountWarehouse(warehouses, defaultBranchId), count_type: 'cycle', notes: '' });
    resetCreateLines();
    setCreateOpen(true);
  };

  useQuickCreateIntent({
    ready: metaReady && !!branchScope.actionBranchId && !branchScope.loading && branchScope.selectedBranchSet.has(branchScope.actionBranchId),
    allowed: can('inventory.count.create'),
    blocked: createOpen || !!viewTarget || !!editTarget || !!confirmTarget || mutationBusy || excelBusy,
    open: openCreate,
  });

  const addFormItem = () => setFormItems([...formItems, { item_id: '', counted_quantity: '', reason: '' }]);
  const addAllFormMaterials = () => { if (createScopeAllowed) setFormItems(previous => appendAllStockCountMaterials(previous, formRawMaterials.map(r => r.id))); };
  const updateFormItem = (idx: number, field: keyof CreateLine, value: string) => setFormItems(formItems.map((l, i) => i === idx ? { ...l, [field]: value } : l));
  const removeFormItem = (idx: number) => setFormItems(formItems.filter((_, i) => i !== idx));

  const exportCountExcel = async () => {
    if (!createScopeAllowed || !form.branch_id || !form.warehouse_id || !branchScope.selectedBranchSet.has(form.branch_id)) {
      show(isAr ? 'اختر فرعًا مسموحًا ومخزنًا قبل تنزيل نموذج الجرد.' : 'Choose an authorized branch and warehouse before exporting.', 'error');
      return;
    }
    if (!warehouses.some((w) => w.id === form.warehouse_id && w.branch_id === form.branch_id && w.is_active)) {
      show(isAr ? 'المخزن لا يتبع الفرع المحدد.' : 'The warehouse does not belong to the selected branch.', 'error');
      return;
    }
    const operation = beginExcelOperation();
    if (!operation) return;
    try {
      const capturedScope = metaScope;
      const snapshot = await loadStockCountExcelSnapshot(form.branch_id, form.warehouse_id);
      if (!isExcelOperationCurrent(operation)) return;
      if (capturedScope !== metaScopeRef.current || excelScopeRef.current.branchId !== form.branch_id || excelScopeRef.current.warehouseId !== form.warehouse_id) {
        show(isAr ? 'تغير نطاق الجرد أثناء تنزيل النموذج. أعد المحاولة للنطاق الحالي.' : 'The count scope changed while exporting. Retry for the current scope.', 'error'); return;
      }
      const columns = stockCountExcelColumns(isAr);
      const branchName = branches.find((b) => b.id === form.branch_id)?.name || form.branch_id;
      const warehouseName = warehouses.find((w) => w.id === form.warehouse_id)?.name || form.warehouse_id;
      await exportToExcelAdvanced({
        data: buildStockCountExcelRows({
          materials: formRawMaterials,
          snapshot,
          branchId: form.branch_id,
          warehouseId: form.warehouse_id,
          isAr,
        }),
        filename: `stock-count-${branchName}-${warehouseName}-${new Date().toISOString().slice(0, 10)}`,
        sheetName: isAr ? 'جرد الخامات' : 'Raw Material Count',
        columns: [columns.rawMaterialId, columns.code, columns.name, columns.systemQuantity,
          columns.countedQuantity, columns.reason, columns.branchId, columns.warehouseId],
      }, () => isExcelOperationCurrent(operation));
    } catch {
      if (!isExcelOperationCurrent(operation)) return;
      show(isAr ? 'تعذر تنزيل نموذج الجرد. راجع صلاحية عرض المخزن ثم أعد المحاولة.' : 'Could not export the count sheet. Check warehouse access and retry.', 'error');
    } finally {
      finishExcelOperation(operation);
    }
  };

  const importCountExcel = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!createScopeAllowed || !form.branch_id || !form.warehouse_id || !branchScope.selectedBranchSet.has(form.branch_id)) {
      show(isAr ? 'اختر الفرع والمخزن المسموح بهما قبل رفع الملف.' : 'Select an authorized branch and warehouse before importing.', 'error');
      return;
    }
    if (!warehouses.some((w) => w.id === form.warehouse_id && w.branch_id === form.branch_id && w.is_active)) {
      show(isAr ? 'المخزن لا يتبع الفرع المحدد.' : 'The warehouse does not belong to the selected branch.', 'error');
      return;
    }
    const operation = beginExcelOperation();
    if (!operation) return;
    try {
      const capturedScope = metaScope;
      const rows = await importFromExcel(file);
      if (!isExcelOperationCurrent(operation)) return;
      const parsed = parseStockCountExcelRows({
        rows,
        materials: formRawMaterials,
        branchId: form.branch_id,
        warehouseId: form.warehouse_id,
        requireComplete: form.count_type === 'full',
        isAr,
      });
      if (parsed.errors.length > 0) {
        show(parsed.errors.slice(0, 5).join('\n') + (parsed.errors.length > 5
          ? (isAr ? `\nو${parsed.errors.length - 5} أخطاء أخرى` : `\nand ${parsed.errors.length - 5} more errors`) : ''), 'error');
        return;
      }
      if (parsed.lines.length === 0) {
        show(isAr ? 'لم يُدخل الملف أي كميات فعلية. املأ عمود الكمية الفعلية ثم أعد رفعه.' : 'The file has no counted quantities. Fill in Counted Quantity and try again.', 'error');
        return;
      }
      if (capturedScope !== metaScopeRef.current || excelScopeRef.current.branchId !== form.branch_id || excelScopeRef.current.warehouseId !== form.warehouse_id) {
        show(isAr ? 'تغير الفرع أو المخزن أثناء رفع الملف. اختر النطاق الحالي ثم أعد الاستيراد.' : 'Branch or warehouse changed while importing. Select the current scope and import again.', 'error');
        return;
      }
      setFormItems(parsed.lines);
      show(isAr
        ? `تم تحميل ${parsed.lines.length} خامة إلى مسودة الجرد فقط. لا يتغير المخزون إلا بعد الحفظ والإرسال والاعتماد والتطبيق.`
        : `Loaded ${parsed.lines.length} items into the draft. Stock changes only after save, submit, approve and apply.`, 'success');
    } catch {
      if (!isExcelOperationCurrent(operation)) return;
      show(isAr ? 'تعذر قراءة ملف الجرد. استخدم نموذج Excel المُنزّل من نفس الفرع والمخزن.' : 'Could not read the count file. Use the exported template for the same branch and warehouse.', 'error');
    } finally {
      finishExcelOperation(operation);
    }
  };

  const createCount = async () => {
    if (mutationLock.current || !can('inventory.count.create') || excelBusy) return;
    if (!createScopeAllowed || !form.branch_id || !form.warehouse_id) { show(t('required') + ': ' + t('branch') + ' / ' + t('warehouse'), 'error'); return; }
    const hasActiveForWarehouse = counts.some((c) => c.warehouse_id === form.warehouse_id && (c.status === 'draft' || c.status === 'submitted'));
    if (hasActiveForWarehouse) show(isAr ? 'توجد بالفعل جلسة جرد قيد المعالجة لهذا المستودع.' : 'An active stock count already exists for this warehouse.', 'warning');
    const selected = formItems.filter(l => l.item_id);
    if (form.count_type === 'full' && (!formRawMaterials.length || selected.length !== formRawMaterials.length
      || formRawMaterials.some(material => !selected.some(line => line.item_id === material.id)))) {
      show(isAr ? 'الجرد الكامل يتطلب كل الخامات النشطة في الفرع. أضف كل الخامات وأدخل الكميات الفعلية.' : 'A full count requires every active branch material. Add all materials and enter actual quantities.', 'error'); return;
    }
    if (new Set(selected.map(l => l.item_id)).size !== selected.length || selected.some(l => !formRawMaterials.some(material => material.id === l.item_id))) { show(isAr ? 'تحقق من الخامات وعدم تكرارها في الفرع.' : 'Check material branch and duplicate lines.', 'error'); return; }
    let items;
    try { items = selected.map((l) => ({
      product_id: null,
      raw_material_id: l.item_id,
      counted_quantity: requireCountedQuantity(l.counted_quantity),
      reason: l.reason || null,
    })); } catch { show(isAr ? 'أدخل كمية جرد فعلية صحيحة لكل بند محدد؛ الصفر مقبول.' : 'Enter an explicit valid counted quantity for every selected item; zero is allowed.', 'error'); return; }
    mutationLock.current = true;
    setMutationBusy(true);
    try {
    const { data, error: err } = await api.inventory.createStockCount({ p_branch_id: form.branch_id, p_warehouse_id: form.warehouse_id, p_count_type: form.count_type, p_notes: form.notes || null, p_items: items.length > 0 ? items : null });
    if (err) { show(err.message, 'error'); return; }
    const result = data as { success: boolean; error?: string; detail?: string } | null;
    if (!result?.success) { show(result?.detail || result?.error || t('error'), 'error'); return; }
    show(t('countSaved'), 'success');
    setCreateOpen(false);
    reloadCounts();
    } catch { show(isAr ? 'تعذر تأكيد نتيجة الجرد. راجع الجلسات المحفوظة قبل إعادة المحاولة.' : 'Count outcome unconfirmed. Review saved counts before retrying.', 'error'); setCreateOpen(false); reloadCounts(); }
    finally { mutationLock.current = false; setMutationBusy(false); }
  };

  const openEdit = (count: StockCount) => {
    setEditTarget(count);
    setEditLines((count.items || []).map((it) => ({ item_kind: it.raw_material_id ? 'raw_material' : 'product', item_id: it.raw_material_id || it.product_id || '', counted_quantity: it.counted_quantity == null ? '' : String(it.counted_quantity), reason: it.reason || '' })));
  };
  const addEditLine = () => setEditLines(prev => [...prev, { item_kind: 'raw_material', item_id: '', counted_quantity: '', reason: '' }]);
  const updateEditLine = (idx: number, patch: Partial<EditLine>) => setEditLines(prev => prev.map((l, i) => i === idx ? { ...l, ...patch } : l));
  const removeEditLine = (idx: number) => setEditLines(prev => prev.filter((_, i) => i !== idx));

  const saveEdit = async () => {
    if (!editTarget || mutationLock.current || !can('inventory.count.create') || editTarget.status !== 'draft') return;
    const selected = editLines.filter(line => line.item_id);
    if (selected.length !== editLines.length || new Set(selected.map(line => `${line.item_kind}:${line.item_id}`)).size !== selected.length || selected.some(line => !(line.item_kind === 'raw_material' ? editRawMaterials : editProducts).some(item => item.id === line.item_id))) { show(isAr ? 'تحقق من اختيار كل بند والفرع وعدم التكرار.' : 'Check every item selection, branch and duplicates.', 'error'); return; }
    let parsed;
    try { parsed = selected.map(line => ({ ...line, qty: requireCountedQuantity(line.counted_quantity) })); }
    catch { show(isAr ? 'أدخل كمية جرد فعلية صحيحة لكل بند محدد؛ الصفر مقبول.' : 'Enter an explicit valid counted quantity for every selected item; zero is allowed.', 'error'); return; }
    mutationLock.current = true;
    setMutationBusy(true);
    try {
      const original = (editTarget.items || []).map(it => ({ item_kind: (it.raw_material_id ? 'raw_material' : 'product') as EditLine['item_kind'], item_id: (it.raw_material_id || it.product_id) as string, counted_quantity: Number(it.counted_quantity), reason: it.reason ?? null })).sort((a,b) => a.item_kind < b.item_kind ? -1 : a.item_kind > b.item_kind ? 1 : a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0);
      requireSuccessfulMutation(await api.inventory.editStockCountDraftItems({
        p_count_id: editTarget.id,
        p_expected: original,
        p_items: parsed.map(line => ({ item_kind: line.item_kind, item_id: line.item_id, counted_quantity: line.qty, reason: line.reason || null })),
      }));
      show(t('countSaved'), 'success');
    } catch (error) {
      show((isAr ? 'تعذر تأكيد حفظ الجرد؛ أعد فتح الجلسة للتحقق: ' : 'Count save unconfirmed; reopen to verify: ') + (error instanceof Error ? error.message : String(error)), 'error');
    } finally {
      setEditTarget(null);
      reloadCounts();
      mutationLock.current = false;
      setMutationBusy(false);
    }
  };

  const runWorkflow = async (action: 'submit' | 'approve' | 'reject' | 'apply') => {
    if (!confirmTarget || mutationLock.current) return;
    mutationLock.current = true;
    setMutationBusy(true);
    try {
    const { count } = confirmTarget;
    const id = count.id;
    let res: { data: { success?: boolean; error?: string; detail?: string } | null; error?: { message: string } | null };
    if (action === 'submit') res = await api.inventory.submitStockCount({ p_stock_count_id: id });
    else if (action === 'approve') res = await api.inventory.approveStockCount({ p_stock_count_id: id });
    else if (action === 'reject') res = await api.inventory.rejectStockCount({ p_stock_count_id: id, p_reason: rejectReason || null });
    else res = await api.inventory.applyStockCount({ p_stock_count_id: id });
    if (res.error) { show(res.error.message, 'error'); return; }
    if (!res.data?.success) { show(res.data?.detail || res.data?.error || t('error'), 'error'); return; }
    const keyMap = { submit: 'countSubmitted', approve: 'countApproved', reject: 'countRejected', apply: 'countApplied' } as const;
    show(t(keyMap[action as keyof typeof keyMap]), 'success');
    await logAudit('update', 'stock_counts', id, { action, count_number: count.count_number });
    setConfirmTarget(null); setRejectReason(''); reloadCounts();
    } catch { show(isAr ? 'تعذر تأكيد نتيجة الإجراء. راجع حالة الجرد.' : 'Could not confirm action outcome. Review count status.', 'error'); setConfirmTarget(null); reloadCounts(); }
    finally { mutationLock.current = false; setMutationBusy(false); }
  };

  const statusPill = (status: string) => {
    const map: Record<string, string> = { draft: 'bg-ui-page-alt text-ui-muted', submitted: 'bg-ui-info-soft text-ui-info', approved: 'bg-ui-success-soft text-ui-success dark:text-ui-success', applied: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400', rejected: 'bg-ui-danger-soft text-ui-danger' };
    const label = statusOptions.find((s) => s.key === status)?.label || status;
    return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${map[status] || map.draft}`}>{label}</span>;
  };
  const typePill = (type: string) => <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-ui-page-alt text-ui-muted">{typeOptions.find((x) => x.key === type)?.label || type}</span>;

  const actors = useMovementActors('stock_counts', counts);
  const columns: Column<StockCount>[] = [
    actors.column('created_by', lang === 'ar' ? 'أنشأ الجرد' : 'Created by', lang === 'ar'),
    actors.column('submitted_by', lang === 'ar' ? 'أرسل الجرد' : 'Submitted by', lang === 'ar'),
    actors.column('approved_by', lang === 'ar' ? 'اعتمد الجرد' : 'Approved by', lang === 'ar'),
    { key: 'number', header: t('countNumber'), render: (c) => <div className="text-sm"><p className="font-medium text-ui-text">{c.count_number || '#' + String(c.id).slice(0, 8)}</p><p className="text-xs text-ui-subtle">{formatRegisterDateTime(c.created_at, lang)}</p></div> },
    { key: 'branch', header: t('branch'), render: (c) => c.branch?.name || '-' },
    { key: 'warehouse', header: t('warehouse'), render: (c) => c.warehouse?.name || '-' },
    { key: 'count_type', header: t('countType'), render: (c) => typePill(c.count_type) },
    { key: 'items_count', header: t('countItems'), render: (c) => c.items?.length || 0 },
    { key: 'status', header: t('status'), render: (c) => statusPill(c.status) },
    { key: 'actions', header: t('actions'), render: (c) => {
      return <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => setViewTarget(c)} className="p-1.5 rounded-md hover:bg-ui-page-alt text-ui-subtle" title={t('viewCountItems')}><Eye className="w-4 h-4" /></button>
        {can('inventory.count.create') && c.status === 'draft' && <><button onClick={() => openEdit(c)} className="p-1.5 rounded-md hover:bg-ui-info-soft text-ui-info" title={t('addCountItem')}><Plus className="w-4 h-4" /></button><button onClick={() => setConfirmTarget({ count: c, action: 'submit' })} className="p-1.5 rounded-md hover:bg-ui-success-soft text-ui-success" title={t('submitCount')}><Send className="w-4 h-4" /></button></>}
        {can('inventory.count.approve') && c.status === 'submitted' && <button onClick={() => setConfirmTarget({ count: c, action: 'approve' })} className="p-1.5 rounded-md hover:bg-ui-success-soft text-ui-success" title={t('approveCount')}><CheckCircle2 className="w-4 h-4" /></button>}
        {can('inventory.count.reject') && c.status === 'submitted' && <button onClick={() => { setConfirmTarget({ count: c, action: 'reject' }); setRejectReason(''); }} className="p-1.5 rounded-md hover:bg-ui-danger-soft text-ui-danger" title={t('rejectCount')}><XCircle className="w-4 h-4" /></button>}
        {can('inventory.count.apply') && c.status === 'approved' && <button onClick={() => setConfirmTarget({ count: c, action: 'apply' })} className="p-1.5 rounded-md hover:bg-purple-50 text-purple-500" title={t('applyCount')}><CheckCheck className="w-4 h-4" /></button>}
      </div>;
    }},
  ];

  const getItemUnitCost = (item: StockCountItem) => Number((item as StockCountItemWithCost).unit_cost || 0);
  const getCountedValue = (item: StockCountItem) => Number(item.counted_quantity || 0) * getItemUnitCost(item);
  const viewTotalValue = (viewTarget?.items || []).reduce((sum, item) => sum + getCountedValue(item), 0);

  const itemColumns: Column<StockCountItem>[] = [
    { key: 'item', header: isAr ? 'الصنف / الخامة' : 'Item / Raw Material', render: (i) => { const product = i.product as Product | undefined; const rawMaterial = i.raw_material as RawMaterial | undefined; const name = product?.name || rawMaterial?.name || '-'; const sub = product?.barcode || (rawMaterial ? (isAr ? 'خامة' : 'Raw material') : ''); return <div className="flex items-center gap-2"><div className="w-8 h-8 rounded-lg bg-ui-page-alt flex items-center justify-center text-xs font-bold text-ui-subtle">{name[0] || '?'}</div><div><p className="font-medium text-ui-text">{name}</p><p className="text-xs text-ui-subtle">{sub}</p></div></div>; } },
    { key: 'system', header: t('systemQuantity'), render: (i) => formatNumber(Number(i.system_quantity)) },
    { key: 'counted', header: t('countedQuantity'), render: (i) => formatNumber(Number(i.counted_quantity)) },
    { key: 'unit_cost', header: isAr ? 'سعر الوحدة' : 'Unit Cost', render: (i) => formatNumber(getItemUnitCost(i), 2) },
    { key: 'counted_value', header: isAr ? 'قيمة الجرد' : 'Count Value', render: (i) => <span className="font-semibold text-ui-text">{formatNumber(getCountedValue(i), 2)}</span> },
    { key: 'variance', header: t('varianceQuantity'), render: (i) => <span className={`font-semibold ${Number(i.variance_quantity) >= 0 ? 'text-ui-success' : 'text-ui-danger'}`}>{Number(i.variance_quantity) >= 0 ? '+' : ''}{formatNumber(Number(i.variance_quantity))}</span> },
    { key: 'variance_value', header: t('varianceValue'), render: (i) => formatNumber(Number(i.variance_value), 2) },
    { key: 'reason', header: t('reason'), render: (i) => i.reason || '-' },
  ];

  const createChoices = createScopeAllowed ? formRawMaterials : [];
  const createMaterialsById = new Map(createChoices.map(material => [material.id, material]));
  const countMaterialLabel = (material: RawMaterial) => material.name + ' (' + (material.unit?.symbol || material.unit?.name || (isAr ? 'وحدة غير محددة' : 'Unit not assigned')) + ')';

  return (
    <DesignSurface testId="stock-counts-page">
      <DesignPageHeader title={t('stockCounts')} subtitle={isAr ? 'جرد الخامات بالمخزن مع الاعتماد وتطبيق الرصيد' : 'Raw-material warehouse counts with approval and stock adjustment'} actions={can('inventory.count.create') ? <Button size="sm" onClick={openCreate} disabled={!metaReady}><ClipboardCheck className="w-4 h-4" /> {t('newStockCount')}</Button> : undefined} />
      {!metaReady && <div role="status" data-testid="stock-count-meta-status" className="flex flex-wrap items-center gap-2 text-sm text-ui-muted">
        {metaFailedScope === metaScope ? <>
          {isAr ? 'تعذر تحميل جميع بيانات الجرد للفرع المحدد.' : 'Could not load all count metadata for the selected branch.'}
          <Button size="sm" variant="outline" onClick={() => void loadMeta()}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
        </> : (lang === 'ar' ? 'تجهيز بيانات الجرد للفرع…' : 'Preparing branch count data…')}
      </div>}
      <InventoryRegisterTools search={<DesignSearch value={search} onChange={setSearch} onSubmitSearch={submitSearch} className="flex-1" label={t('search')} placeholder={t('search')} testId="stock-counts-search" />} testId="stock-counts-search-panel" filterClassName="flex flex-col sm:flex-row gap-3" searchInitiallyInFilters><Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="sm:w-44"><option value="all">{t('all')}</option>{statusOptions.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select><Select value={branchId} onChange={(e) => setBranchId(e.target.value)} className="sm:w-48"><option value="">{t('allBranches')}</option>{visibleBranches.map((br) => <option key={br.id} value={br.id}>{br.name}</option>)}</Select></InventoryRegisterTools>
      <DesignPanel testId="stock-counts-table-panel"><DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} error={error} emptyMessage={t('noData')} /><DesignPagination loaded={counts.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} /></DesignPanel>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title={t('newStockCount')} size="lg"><div className="space-y-4">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3"><Select label={t('branch')} value={form.branch_id} onChange={(e) => { const nextBranchId = e.target.value; if (!visibleBranches.some(b => b.id === nextBranchId)) return; setForm({ ...form, branch_id: nextBranchId, warehouse_id: resolveStockCountWarehouse(warehouses, nextBranchId) }); resetCreateLines(); }}>{!visibleBranches.some(b => b.id === form.branch_id) && <option value="" disabled>{isAr ? 'اختر الفرع' : 'Choose branch'}</option>}{visibleBranches.map((br) => <option key={br.id} value={br.id}>{br.name}</option>)}</Select><Select label={t('warehouse')} value={form.warehouse_id} disabled={!formWarehouses.length || !metaReady} onChange={(e) => { if (!formWarehouses.some(w => w.id === e.target.value)) return; setForm({ ...form, warehouse_id: e.target.value }); resetCreateLines(); }}>{!formWarehouses.some(w => w.id === form.warehouse_id) && <option value="" disabled>{formWarehouses.length ? (isAr ? 'اختر المخزن' : 'Choose warehouse') : (isAr ? 'لا يوجد مخزن نشط في الفرع' : 'No active warehouse in branch')}</option>}{formWarehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select><Select label={t('countType')} value={form.count_type} onChange={(e) => setForm({ ...form, count_type: e.target.value })}>{typeOptions.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</Select></div>
        <p className="text-xs text-ui-subtle">{isAr ? 'الجرد يطبق على الخامة داخل المخزن المحدد، وليس على رصيد منتج جاهز.' : 'The count applies to the raw material in the selected warehouse, not to finished-product stock.'}</p>
        <div className="rounded-lg border border-ui-border bg-ui-page-alt/40 p-3" data-testid="stock-count-excel-tools">
          <div className="flex flex-wrap items-center gap-2">
            <input ref={countExcelInputRef} type="file" accept=".xlsx,.xls" className="hidden"
              onChange={importCountExcel} data-testid="stock-count-excel-input" />
            <Button variant="outline" size="sm" onClick={exportCountExcel}
              disabled={excelBusy || !createScopeAllowed}>
              <Download className="h-4 w-4" /> {isAr ? 'تنزيل نموذج الجرد Excel' : 'Export Count Excel'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => countExcelInputRef.current?.click()}
              disabled={excelBusy || !createScopeAllowed}>
              <Upload className="h-4 w-4" /> {isAr ? 'استيراد الكميات من Excel' : 'Import Count Excel'}
            </Button>
          </div>
          <p className="mt-2 text-xs text-ui-subtle">
            {isAr
              ? 'اختر الفرع والمخزن ثم نزّل النموذج وأدخل الكميات الفعلية. الاستيراد يملأ المسودة فقط ولا يغيّر الرصيد حتى الحفظ والإرسال والاعتماد والتطبيق.'
              : 'Choose branch and warehouse, export the template and fill counted quantities. Import edits the draft only; stock changes after save, submit, approve and apply.'}
          </p>
        </div>
        {imageScopeAllowed&&<ImageReviewDialog key={branchScope.scopeKey+':'+form.branch_id+':'+form.warehouse_id+':'+imageLifecycleKey} catalog={countImageCatalog} lang={lang} profile="stock_count"
          trigger={isAr?'قراءة الجرد من صورة':'Read count from image'} title={isAr?'مراجعة كميات الجرد':'Review counted quantities'}
          rootTestId="stock-count-image-tools" popupTestId="stock-count-image-review"
          onCommitRows={rows=>{
            if(draftLifecycleRef.current!==draftLifecycle||!liveImageScopeRef.current||!imageScopeAllowed||mutationLock.current||excelOperationRef.current||excelScopeRef.current.branchId!==form.branch_id||excelScopeRef.current.warehouseId!==form.warehouse_id)return false;
            const next=buildStockCountImageDraft(rows,countImageCatalog,liveFormItemsRef.current,form.count_type==='full');
            if(!next){show(isAr?'راجع الوحدة والخامات المكررة في المسودة؛ لم تضف أي كمية.':'Check units and duplicate materials in the draft; no quantities added.','error');return false;}
            liveFormItemsRef.current=next;
            setFormItems(next);return true;
          }}/>}
        <Input label={t('notes')} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder={isAr ? 'ملاحظات اختيارية' : 'Optional notes'} />
        <div><div className="flex items-center justify-between mb-2"><p className="text-sm font-medium text-ui-muted">{t('countItems')}</p><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={addAllFormMaterials} disabled={!createScopeAllowed || !formRawMaterials.length} data-testid="stock-count-add-all-raw">{isAr ? 'إضافة كل الخامات' : 'Add all raw materials'}</Button><Button variant="outline" size="sm" onClick={addFormItem} disabled={!createScopeAllowed}><Plus className="w-4 h-4" /> {t('addCountItem')}</Button></div></div><p className="text-xs text-ui-muted" data-testid="stock-count-raw-coverage">{isAr ? 'الخامات النشطة في الفرع: ' + formRawMaterials.length + '. أدخل الكمية الفعلية لكل بند؛ لا تُفترض كمية أو وحدة.' : 'Active branch materials: ' + formRawMaterials.length + '. Enter the actual quantity for every item; no quantity or unit is assumed.'}</p>{missingImageUnits > 0 && <p className="text-xs text-ui-warning">{isAr ? missingImageUnits + ' خامات بلا وحدة قياس محددة تظهر يدويًا، ولا تُقرأ تلقائيًا من الصورة حتى مراجعة الوحدة.' : missingImageUnits + ' materials with no known measurement unit are visible manually, but excluded from image reading until the unit is reviewed.'}</p>}<div className="space-y-2">{formItems.map((l, idx) => <div key={form.branch_id+':'+form.warehouse_id+':'+form.count_type+':'+idx} className="grid grid-cols-12 gap-2 items-end"><div className="col-span-6">{form.count_type === 'full' && createMaterialsById.has(l.item_id) ? <div data-testid="stock-count-full-material" className="min-h-10 rounded-md border border-ui-border px-2 py-2 text-sm text-ui-text">{countMaterialLabel(createMaterialsById.get(l.item_id)!)}</div> : <Select label={idx === 0 ? (isAr ? 'الخامة' : 'Raw material') : undefined} value={l.item_id} onChange={(e) => updateFormItem(idx, 'item_id', e.target.value)}><option value="">{isAr ? 'اختر الخامة' : 'Choose raw material'}</option>{createChoices.map((item) => <option key={item.id} value={item.id}>{countMaterialLabel(item)}</option>)}</Select>}</div><div className="col-span-3"><Input label={idx === 0 ? t('countedQuantity') : undefined} type="number" step="0.0001" value={l.counted_quantity} onChange={(e) => updateFormItem(idx, 'counted_quantity', e.target.value)} placeholder="0" /></div><div className="col-span-2"><Input label={idx === 0 ? t('reason') : undefined} value={l.reason} onChange={(e) => updateFormItem(idx, 'reason', e.target.value)} placeholder={isAr ? 'سبب' : 'Reason'} /></div><div className="col-span-1 flex justify-end"><button onClick={() => removeFormItem(idx)} className="p-2 rounded-md hover:bg-ui-danger-soft text-ui-danger"><Trash2 className="w-4 h-4" /></button></div></div>)}</div></div>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setCreateOpen(false)}>{t('cancel')}</Button><Button onClick={createCount} disabled={mutationBusy || excelBusy || !createScopeAllowed}>{t('save')}</Button></div>
      </div></Modal>

      <Modal open={!!viewTarget} onClose={() => setViewTarget(null)} title={t('countItems') + (viewTarget?.count_number ? ` - ${viewTarget.count_number}` : '')} size="lg">{viewTarget && <div className="space-y-3"><div className="flex items-center justify-between rounded-lg bg-ui-page-alt px-4 py-3"><span className="text-sm text-ui-muted">{isAr ? 'إجمالي قيمة الجرد' : 'Total Count Value'}</span><span className="text-lg font-bold text-ui-text">{formatNumber(viewTotalValue, 2)}</span></div><DataTable columns={itemColumns} data={viewTarget.items || []} emptyMessage={t('noData')} /></div>}</Modal>
      <Modal open={!!editTarget} onClose={() => setEditTarget(null)} title={t('editCountItem')} size="lg">{editTarget && <div className="space-y-4"><div className="flex items-center justify-between"><p className="text-sm font-medium text-ui-muted">{t('countItems')}</p><Button variant="outline" size="sm" onClick={addEditLine}><Plus className="w-4 h-4" /> {t('addCountItem')}</Button></div><div className="space-y-2">{editLines.map((l, idx) => <div key={idx} className="grid grid-cols-12 gap-2 items-end"><div className="col-span-6"><Select label={idx === 0 ? (isAr ? 'الصنف / الخامة' : 'Product / material') : undefined} value={l.item_id ? l.item_kind + ':' + l.item_id : ''} onChange={e => { const [kind,id] = e.target.value.split(':'); updateEditLine(idx, { item_kind: kind === 'product' ? 'product' : 'raw_material', item_id: id || '' }); }}><option value="">{isAr ? 'اختر بنداً' : 'Choose item'}</option><optgroup label={isAr ? 'الخامات' : 'Raw materials'}>{editRawMaterials.map(r => <option key={r.id} value={'raw_material:' + r.id}>{r.name}</option>)}</optgroup><optgroup label={isAr ? 'المنتجات' : 'Products'}>{editProducts.map(p => <option key={p.id} value={'product:' + p.id}>{p.name}</option>)}</optgroup></Select></div><div className="col-span-3"><Input label={idx === 0 ? t('countedQuantity') : undefined} type="number" step="0.0001" value={l.counted_quantity} onChange={(e) => updateEditLine(idx, { counted_quantity: e.target.value })} placeholder="0" /></div><div className="col-span-2"><Input label={idx === 0 ? t('reason') : undefined} value={l.reason} onChange={(e) => updateEditLine(idx, { reason: e.target.value })} placeholder={isAr ? 'سبب' : 'Reason'} /></div><div className="col-span-1 flex justify-end"><button onClick={() => removeEditLine(idx)} className="p-2 rounded-md hover:bg-ui-danger-soft text-ui-danger"><Trash2 className="w-4 h-4" /></button></div></div>)}</div><div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setEditTarget(null)}>{t('cancel')}</Button><Button onClick={saveEdit} disabled={mutationBusy}>{t('save')}</Button></div></div>}</Modal>
      <ConfirmDialog open={!!confirmTarget && confirmTarget.action !== 'reject'} onClose={() => setConfirmTarget(null)} onConfirm={() => confirmTarget && runWorkflow(confirmTarget.action)} title={confirmTarget?.action ? t(confirmTarget.action === 'submit' ? 'submitCount' : confirmTarget.action === 'approve' ? 'approveCount' : 'applyCount') : ''} message={confirmTarget?.action ? (confirmTarget.action === 'submit' ? t('submitCountConfirm') : confirmTarget.action === 'approve' ? t('approveCountConfirm') : t('applyCountConfirm')) : ''} confirmLabel={t('save')} cancelLabel={t('cancel')} />
      <Modal open={!!confirmTarget && confirmTarget.action === 'reject'} onClose={() => setConfirmTarget(null)} title={t('rejectCount')} size="sm"><div className="space-y-4"><p className="text-sm text-ui-subtle">{t('rejectCountConfirm')}</p><Input label={t('reason')} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder={isAr ? 'سبب الرفض' : 'Rejection reason'} /><div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setConfirmTarget(null)}>{t('cancel')}</Button><Button variant="danger" onClick={() => runWorkflow('reject')} disabled={mutationBusy}>{t('rejectCount')}</Button></div></div></Modal>
    </DesignSurface>
  );
}
