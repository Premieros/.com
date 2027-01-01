import { fetchAllReportRows, type RangePageQuery } from '@/features/reporting/fetchAllReportRows';
import { ProcurementRegisterTools } from '../components/ProcurementRegisterTools';
import { receiveRawShortagePurchaseWindow, type RawShortageAdvice, type RawShortageReceiver } from '../services/rawShortagePurchaseDraft';
import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';
import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useMovementActors, fetchMovementActors, movementActorLabel } from '@/hooks/useMovementActors';
import { useServerListSearch } from '@/hooks/useServerListSearch';
import { useEffect, useLayoutEffect, useState, useMemo, useRef, type KeyboardEvent } from 'react';
import { Plus, Trash2, Eye, Download, Send, Check, X, PackageOpen, RotateCcw, Edit2 } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useToast } from '@/components/Toast';
import { purchaseReturnFailureMessage } from '@/features/trade/utils/purchaseReturnErrors';
import { convertPurchaseLineUnit } from '../services/purchasePriceUnits';
import { createPurchasePriceLookup } from '../services/purchaseRawApprovedPrice';
import { forgetPurchaseSave, purchaseSaveKey, readPurchaseSave, rememberPurchaseSave } from '../services/purchaseSaveAttempt';
import { PurchaseRawQuickPicker } from '../components/PurchaseRawQuickPicker';
import { PurchaseInvoiceImageDraft, type ScanCatalogItem, type ScannedPurchaseLine } from '../components/PurchaseInvoiceImageDraft';
import type { ImageCatalogCreateInput } from '@/components/ocr/ImageReviewGrid';
import { invalidatePosCatalogCache } from '@/core/offline/invalidatePosCatalogCache';
import { DesignSurface, DesignPageHeader, DesignSearch, DesignPagination } from '@/components/design';
import { DesignListPanel } from '@/components/design/DesignListPanel';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { BranchBadge } from '@/components/BranchBadge';
import { formatFinancialCurrency, formatCurrency, formatDate, generateInvoiceNumber } from '@/lib/format';
import { exportToExcel } from '@/lib/excel';
import { logAudit } from '@/lib/audit';
import { useCan } from '@/lib/permissions';
import { useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import { purchasePaymentLabel, supplierOutstanding } from '@/lib/businessMetrics';
import { useOperationalGuard, PrerequisiteAlertBanner, PREREQUISITE_STEPS } from '@/core/guard';
import type { Purchase, Supplier, Product, Warehouse, RpcResult, RawMaterial } from '@/lib/types';

interface PurchaseFormItem {
  line_type: 'product' | 'raw';
  product_id: string;
  raw_material_id: string;
  unit_name: string;
  quantity: number;
  unit_cost: number;
  // Frontend-only metadata; never included in the purchase RPC payload.
  priceTicket?: number;
  priceStatus?: 'pending' | 'manual';
}

type InlineRawUnit = { id: string; name: string; symbol?: string | null };

const EMPTY_LINE: PurchaseFormItem = { line_type: 'product', product_id: '', raw_material_id: '', unit_name: 'piece', quantity: 1, unit_cost: 0 };

type SupplierOption = Pick<Supplier, 'id' | 'branch_id' | 'name'>;
type WarehouseOption = Pick<Warehouse, 'id' | 'branch_id' | 'name' | 'is_active'>;
type ProductOption = Pick<Product, 'id' | 'name' | 'sku' | 'barcode'>;
type RawMaterialOption = Pick<RawMaterial, 'id' | 'branch_id' | 'name' | 'code' | 'unit_id'> & {
  unit?: Pick<NonNullable<RawMaterial['unit']>, 'name' | 'symbol'> | null;
};

// PostgreSQL reports these classes only after rejecting the transaction; transport
// and gateway errors don't establish whether an invoice was committed.
function purchaseErrorConfirmsRejection(error: { code?: string }): boolean {
  return /^(22|23|42)[A-Z0-9]{3}$/.test(error.code || '') || error.code === 'P0001';
}

export function PurchasesPage() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const history = useHistoryAccess();
  const { show } = useToast();
  const can = useCan();
  const navigate = useNavigate();
  const { search, setSearch, searchTerm, submitSearch } = useServerListSearch();
  const [showAuditRevisions, setShowAuditRevisions] = useState(false);
  const { rows: items, loading, error, total, hasMore, loadMore, loadingMore, refresh: reloadPurchases, fetchAll: fetchAllPurchases } = usePaginatedRows<Purchase>({
    table: 'purchases',
    select: '*, supplier:suppliers(name), search_supplier:suppliers()',
    order: { column: 'created_at', ascending: false },
    branch_ids: branchScope.selectedBranchIds,
    filters: [{ column: 'is_superseded_purchase_revision', value: showAuditRevisions }],
    or: history.minIso ? `created_at.gte.${history.minIso},status.in.(draft,submitted,approved,partial)` : undefined,
    search: { term: searchTerm, columns: ["invoice_number"], relations: {"search_supplier":["name"]} },
    pageSize: 20,
    strictPageSize: true,
  });
  const { effectiveSettings } = useSettings();
  const { branches } = useBranches();
  const location = useLocation();
  const shortageNonce = new URLSearchParams(location.search).get('rawShortage');
  const [incomingShortage, setIncomingShortage] = useState<RawShortageAdvice | null>(null);
  const [shortageScope, setShortageScope] = useState<RawShortageAdvice | null>(null);
  const shortageReceiver = useRef<RawShortageReceiver | null>(null);
  const {
    guardPurchase,
    interceptDbError,
    startGuidance,
  } = useOperationalGuard();
  const currency = effectiveSettings(branchScope.selectedBranchIds.length === 1 ? branchScope.selectedBranchIds[0] : branchFilter)?.currency || 'EGP';
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [rawMaterials, setRawMaterials] = useState<RawMaterialOption[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const metaRequest = useRef(0);
  const [metaReadyBranch, setMetaReadyBranch] = useState<string | null>(null);
  const [metaFailed, setMetaFailed] = useState<string | null>(null);
  const [rawUnits, setRawUnits] = useState<InlineRawUnit[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null);
  const [viewModal, setViewModal] = useState<Purchase | null>(null);
  const purchaseViewRevision = useRef(0);
  const editReadRevision = useRef(0);
  const [editRead, setEditRead] = useState<{ invoice: string; status: 'loading' | 'error' } | null>(null);
  const editScope = JSON.stringify([user?.id || null, branchScope.loading, branchScope.actionBranchId, branchScope.selectedBranchIds, can('purchases.manage')]);
  useLayoutEffect(() => {
    setEditRead(null);
    return () => { ++editReadRevision.current; };
  }, [editScope]);
  const retireEditRead = () => { ++editReadRevision.current; setEditRead(null); };
  const [purchaseViewStatus, setPurchaseViewStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const purchaseSaveLock = useRef(false);
  const currentCreateOperation = useRef<string | null>(null);
  const unresolvedPurchaseRef = useRef<string | null>(null);
  const [purchaseSaving, setPurchaseSaving] = useState(false);
  const [unresolvedPurchase, setUnresolvedPurchase] = useState<string | null>(null);
  const [, refreshRecovery] = useState(0);
  const recoveryKey = user?.id && can('purchases.manage') ? purchaseSaveKey(user.id) : null;
  let pendingCreate: ReturnType<typeof readPurchaseSave> = null;
  let purchaseStorageUnavailable = false;
  if (recoveryKey) {
    try { pendingCreate = readPurchaseSave(recoveryKey); }
    catch { purchaseStorageUnavailable = true; }
  }
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === recoveryKey) refreshRecovery((n) => n + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [recoveryKey]);
  const [viewItems, setViewItems] = useState<{ name: string; quantity: number; unit_name: string; unit_cost: number; total: number }[]>([]);
  const [rawModalOpen, setRawModalOpen] = useState(false);
  const [rawTargetLine, setRawTargetLine] = useState<number | null>(null);
  const [rawForm, setRawForm] = useState({ code: '', name: '', unit_id: '' });

  const [form, setForm] = useState({
    supplier_id: '',
    warehouse_id: '',
    branch_id: '',
    payment_method: 'cash',
    notes: '',
  });
  const [lineItems, setLineItems] = useState<PurchaseFormItem[]>([{ ...EMPTY_LINE }]);
  // Load only the authoritative action branch, or the explicitly selected
  // invoice branch when an aggregate view opens a form or edits a row.
  const desiredMetaBranch = modalOpen ? form.branch_id : branchScope.actionBranchId;
  const metaBranch = !branchScope.loading && desiredMetaBranch && branchScope.selectedBranchSet.has(desiredMetaBranch)
    ? desiredMetaBranch : null;
  const metaKey = user?.id && metaBranch ? JSON.stringify([user.id, metaBranch]) : null;
  const metaReady = !!metaKey && metaReadyBranch === metaKey;
  const formMetaReady = modalOpen && !!form.branch_id && metaReady;
  // Bound OCR creation to the live invoice scope. An old asynchronous result
  // must never enter another branch's catalogue or purchase draft.
  const scanCreateLock = useRef(false);
  const [scanCreating, setScanCreating] = useState(false);
  const unconfirmedScanCodes = useRef(new Set<string>());
  const scanScope = useRef('');
  const scanScopeKey = formMetaReady && !editingPurchase && can('purchases.manage')
    ? JSON.stringify([metaKey, form.branch_id, user?.id, can('products.create'), can('raw_materials.manage')]) : '';
  scanScope.current = scanScopeKey;

  const hasSelectedLines = lineItems.some(line => !!line.product_id || !!line.raw_material_id);
  const formCurrency = effectiveSettings(form.branch_id)?.currency || currency;
  const lineGrid = useRef<HTMLDivElement>(null);
  const priceSequence = useRef(0);
  const [lookupPurchasePrice] = useState(() => createPurchasePriceLookup());
  const canReadApprovedPrice = can('raw_materials.view') || can('raw_materials.manage') || can('reports.costing');
  const currentPriceScope = JSON.stringify([user?.id, form.branch_id, canReadApprovedPrice]);
  const purchasePriceScope = useRef(currentPriceScope);
  const lastPriceScope = useRef(currentPriceScope);
  purchasePriceScope.current = currentPriceScope;
  useEffect(() => {
    if (lastPriceScope.current === currentPriceScope) return;
    lastPriceScope.current = currentPriceScope;
    setLineItems((current) => current.map((line) => line.priceStatus === 'pending'
      ? { ...line, priceTicket: undefined, priceStatus: 'manual' }
      : line));
  }, [currentPriceScope]);
  const formRawMaterials = useMemo(
    () => formMetaReady ? rawMaterials.filter((material) => material.branch_id === form.branch_id) : [],
    [rawMaterials, form.branch_id, formMetaReady],
  );
  const selectedRawIds = useMemo(
    () => new Set(lineItems.filter((line) => line.line_type === 'raw' && line.raw_material_id).map((line) => line.raw_material_id)),
    [lineItems],
  );

  async function loadMeta() {
    const request = ++metaRequest.current;
    setMetaReadyBranch(null);
    setMetaFailed(null);
    if (!metaBranch || !metaKey) return;
    const scope = metaKey;
    // Every choice must be available, including the raw item at the tail of a
    // large catalog. Stop requesting additional pages if the draft scope changes.
    const readAll = <T,>(query: RangePageQuery<T>) => fetchAllReportRows<T>({
      range(from, to) {
        if (request !== metaRequest.current) return Promise.reject(new Error('PURCHASE_METADATA_SCOPE_CHANGED'));
        return query.range(from, to);
      },
    }, 500);
    const supplierQuery = supabase.from('suppliers').select('id,branch_id,name').order('name').eq('branch_id', metaBranch);
    const productQuery = supabase.from('products').select('id,name,sku,barcode').eq('is_active', true).order('name').eq('branch_id', metaBranch);
    const rawMaterialQuery = supabase.from('raw_materials').select('id,branch_id,name,code,unit_id,unit:measurement_units!raw_materials_unit_id_fkey(name,symbol)').eq('is_active', true).order('name').eq('branch_id', metaBranch);
    const warehouseQuery = supabase.from('warehouses').select('id,branch_id,name,is_active').order('name').eq('branch_id', metaBranch);
    try {
    const [s, pr, rm, w, u] = await Promise.all([
      readAll(supplierQuery.order('id')),
      readAll(productQuery.order('id')),
      readAll(rawMaterialQuery.order('id')),
      readAll(warehouseQuery.order('id')),
      readAll(supabase.from('measurement_units').select('id,name,symbol').eq('is_active', true).order('name').order('id')),
    ]);
    if (request !== metaRequest.current) return;
    setMetaReadyBranch(scope);
    setSuppliers(s as SupplierOption[]);
    setProducts(pr as ProductOption[]);
    setRawMaterials(rm as unknown as RawMaterialOption[]);
    setWarehouses(w as WarehouseOption[]);
    setRawUnits(u as InlineRawUnit[]);
    } catch {
      if (request === metaRequest.current) setMetaFailed(scope);
    }
  }
  useEffect(() => { void loadMeta(); return () => { ++metaRequest.current; }; }, [metaKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Restore draft if returning from guided prerequisite setup
  useEffect(() => {
    const state = location.state as { restoredDraft?: { form?: typeof form; lineItems?: PurchaseFormItem[] }; fromGuidance?: boolean } | null;
    if (state?.fromGuidance && state?.restoredDraft) {
      retireEditRead();
      if (state.restoredDraft.form) setForm((prev) => ({
        ...prev,
        ...state.restoredDraft?.form,
        branch_id: state.restoredDraft?.form?.branch_id || branchScope.actionBranchId || '',
      }));
      if (state.restoredDraft.lineItems) setLineItems(state.restoredDraft.lineItems.map((line) => ({
        ...line,
        priceTicket: undefined,
        priceStatus: line.priceStatus === 'pending' ? 'manual' : line.priceStatus,
      })));
      setEditingPurchase(null);
      setModalOpen(true);
    }
  }, [location.state]);

  const filtered = items.filter((p) => !search || p.invoice_number.toLowerCase().includes(search.toLowerCase()) || (p as Purchase & { supplier?: Supplier }).supplier?.name.toLowerCase().includes(search.toLowerCase()));
  const formWarehouses = useMemo(
    () => formMetaReady ? warehouses.filter((warehouse) => warehouse.branch_id === form.branch_id) : [],
    [warehouses, form.branch_id, formMetaReady],
  );
  const formSuppliers = useMemo(
    () => formMetaReady ? suppliers.filter((supplier) => supplier.branch_id === form.branch_id) : [],
    [suppliers, form.branch_id, formMetaReady],
  );

  const subtotal = useMemo(() => lineItems.reduce((s, i) => s + i.quantity * i.unit_cost, 0), [lineItems]);

  const openAdd = () => {
    const targetBranchId = branchScope.actionBranchId;
    if (!can('purchases.manage') || !targetBranchId || !metaReady || modalOpen || purchaseSaving || unresolvedPurchase || pendingCreate || purchaseStorageUnavailable) return;
    currentCreateOperation.current = null;
    setShortageScope(null);
    const targetSupplier = suppliers.find((supplier) => supplier.branch_id === targetBranchId);
    const targetWarehouse = warehouses.find((warehouse) => warehouse.branch_id === targetBranchId);
    const draft = {
      supplier_id: targetSupplier?.id || '',
      warehouse_id: targetWarehouse?.id || '',
      branch_id: targetBranchId,
      payment_method: 'cash',
      notes: '',
    } satisfies typeof form;
    const draftLines = [{ ...EMPTY_LINE }];
    const allowed = guardPurchase({
      warehousesCount: warehouses.length,
      suppliersCount: suppliers.length,
      productsCount: products.length,
      rawMaterialsCount: rawMaterials.length,
      formData: { form: draft, lineItems: draftLines },
    });
    if (!allowed) return;

    retireEditRead();
    setEditingPurchase(null);
    setForm(draft);
    setLineItems(draftLines);
    setModalOpen(true);
  };

  useQuickCreateIntent({
    ready: !!branchScope.actionBranchId && metaReady,
    allowed: can('purchases.manage'),
    blocked: modalOpen || !!viewModal || rawModalOpen || purchaseSaving || !!unresolvedPurchase || !!pendingCreate || purchaseStorageUnavailable,
    open: openAdd,
  });

  const openEdit = async (purchase: Purchase) => {
    if (!user?.id || branchScope.loading || !branchScope.selectedBranchSet.has(purchase.branch_id || '')
      || !can('purchases.manage') || purchase.status !== 'completed' || modalOpen) return;
    const revision = ++editReadRevision.current;
    setEditRead({ invoice: purchase.invoice_number, status: 'loading' });
    try {
      const { data, error: itemsError } = await supabase
        .from('purchase_items')
        .select('product_id,raw_material_id,unit_name,quantity,unit_cost')
        .eq('purchase_id', purchase.id)
        .order('created_at');
      if (editReadRevision.current !== revision) return;
      if (itemsError) { setEditRead({ invoice: purchase.invoice_number, status: 'error' }); return; }

      const editableLines = ((data || []) as Array<Record<string, unknown>>).map((row) => ({
        line_type: row.raw_material_id ? 'raw' as const : 'product' as const,
        product_id: String(row.product_id || ''),
        raw_material_id: String(row.raw_material_id || ''),
        unit_name: String(row.unit_name || 'piece'),
        quantity: Number(row.quantity || 0),
        unit_cost: Number(row.unit_cost || 0),
      }));
      if (editableLines.length === 0) {
        setEditRead(null);
        show(lang === 'ar' ? 'لا توجد بنود قابلة للتعديل في الفاتورة' : 'No editable items were found for this invoice', 'error');
        return;
      }

      setEditRead(null);
      setEditingPurchase(purchase);
      setForm({
        supplier_id: purchase.supplier_id || '',
        warehouse_id: purchase.warehouse_id || '',
        branch_id: purchase.branch_id || '',
        payment_method: purchase.payment_method || 'cash',
        notes: purchase.notes || '',
      });
      setLineItems(editableLines);
      setViewModal(null);
      setModalOpen(true);
    } catch {
      if (editReadRevision.current === revision) setEditRead({ invoice: purchase.invoice_number, status: 'error' });
    }
  };

  const addLine = () => setLineItems((current) => [...current, { ...EMPTY_LINE }]);
  const updateLine = (i: number, field: keyof PurchaseFormItem, value: string | number) => {
    setLineItems((current) => current.map((line, index) => index !== i ? line : {
      ...line,
      [field]: value,
      ...(field === 'unit_cost' ? { priceTicket: undefined, priceStatus: undefined } : {}),
      ...(field === 'line_type' ? { product_id: '', raw_material_id: '', unit_name: 'piece', unit_cost: 0, priceTicket: undefined, priceStatus: undefined } : {}),
    }));
  };
  const changePurchaseUnit = (index: number, nextUnit: string) => {
    const line = lineItems[index];
    if (!line || line.line_type !== 'raw') return;
    const converted = convertPurchaseLineUnit(line, nextUnit);
    if (!converted) {
      show(lang === 'ar'
        ? 'لا يمكن تحويل هذه الوحدة تلقائيًا. اختر وحدة متوافقة مع الخامة أو راجع الوحدة والسعر قبل الحفظ.'
        : 'This unit cannot be converted automatically. Choose a compatible unit or review the unit and price before saving.',
      'error');
      return;
    }
    setLineItems(current => current.map((item, idx) => idx === index && item === line
      ? { ...item, ...converted, priceTicket: undefined, priceStatus: item.priceStatus === 'pending' ? 'manual' : item.priceStatus } : item));
  };
  const removeLine = (i: number) => setLineItems((current) => current.filter((_, idx) => idx !== i));

  const rawUnitName = (id: string) => {
    const rm = rawMaterials.find((m) => m.id === id);
    return rm?.unit?.symbol || rm?.unit?.name || 'وحدة';
  };

  const purchaseUnitOptions = (id: string) => {
    const stockUnit = rawUnitName(id);
    const normalized = stockUnit.trim().toLowerCase();
    if (['جم', 'g', 'gr', 'gm', 'gram', 'grams'].includes(normalized)) {
      return [
        { value: 'جم', label: lang === 'ar' ? 'جرام' : 'g' },
        { value: 'kg', label: lang === 'ar' ? 'كيلوجرام' : 'kg' },
      ];
    }
    if (['كجم', 'كغ', 'كيلو', 'kg', 'kgs', 'kilogram', 'kilograms'].includes(normalized)) {
      return [
        { value: 'kg', label: lang === 'ar' ? 'كيلوجرام' : 'kg' },
        { value: 'جم', label: lang === 'ar' ? 'جرام' : 'g' },
      ];
    }
    if (['مل', 'ml', 'mil', 'milliliter', 'milliliters'].includes(normalized)) {
      return [
        { value: 'مل', label: lang === 'ar' ? 'مل' : 'ml' },
        { value: 'liter', label: lang === 'ar' ? 'لتر' : 'liter' },
      ];
    }
    if (['ل', 'لتر', 'l', 'lt', 'liter', 'litre', 'liters', 'litres'].includes(normalized)) {
      return [
        { value: 'liter', label: lang === 'ar' ? 'لتر' : 'liter' },
        { value: 'مل', label: lang === 'ar' ? 'مل' : 'ml' },
      ];
    }
    if (['قطعة', 'حبة', 'each', 'ea', 'pcs', 'pc', 'piece', 'pieces'].includes(normalized)) {
      return [{ value: 'قطعة', label: lang === 'ar' ? 'قطعة' : 'each' }];
    }
    if (['كيس', 'باكيت', 'packet', 'pack', 'bag'].includes(normalized)) {
      return [{ value: 'كيس', label: lang === 'ar' ? 'كيس' : 'packet' }];
    }
    return [{ value: stockUnit, label: stockUnit }];
  };

  // The shortage handoff is advisory and one-use. It never resumes a sale or
  // writes a purchase. Independently require the current native create scope,
  // metadata and recovery guards before opening the existing invoice modal.
  const liveShortageScope = useRef({
    ownerId: user?.id, branchId: branchScope.actionBranchId, allowed: can('purchases.view') && can('purchases.manage'),
  });
  liveShortageScope.current = { ownerId: user?.id, branchId: branchScope.actionBranchId, allowed: can('purchases.view') && can('purchases.manage') };
  const removeShortageNonce = () => {
    const params = new URLSearchParams(location.search);
    params.delete('rawShortage');
    navigate({ pathname: location.pathname, search: params.toString() ? '?' + params.toString() : '' }, { replace: true, state: location.state });
  };
  const rejectShortageDraft = () => {
    shortageReceiver.current?.reject();
    setIncomingShortage(null);
    removeShortageNonce();
    show(lang === 'ar'
      ? 'تعذر تجهيز مسودة نقص الخامات. راجع الفرع والصلاحيات وإعدادات الخامات والمورد أو محاولة حفظ معلقة؛ لم تُرسل مشتريات.'
      : 'Could not prepare the shortage draft. Review branch access, units, supplier setup or a pending purchase; no purchase was sent.', 'warning');
  };
  useEffect(() => {
    if (!shortageNonce || !user?.id || branchScope.loading) return;
    const branchId = branchScope.actionBranchId;
    if (!branchId || !liveShortageScope.current.allowed) { rejectShortageDraft(); return; }
    const ownerId = user.id;
    const receiver = receiveRawShortagePurchaseWindow(shortageNonce, ownerId, branchId, (advice) => {
      if (liveShortageScope.current.ownerId !== ownerId || liveShortageScope.current.branchId !== branchId
        || !liveShortageScope.current.allowed) { rejectShortageDraft(); return; }
      setIncomingShortage(advice);
    }, rejectShortageDraft);
    if (!receiver) { rejectShortageDraft(); return; }
    shortageReceiver.current = receiver;
    return () => { receiver.close(); if (shortageReceiver.current === receiver) shortageReceiver.current = null; };
    // Scope changes invalidate the one-use channel; do not reconnect on metadata/form renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortageNonce, user?.id, branchScope.actionBranchId, branchScope.loading, can('purchases.view'), can('purchases.manage')]);

  useEffect(() => {
    if (!incomingShortage) return;
    if (!user?.id || incomingShortage.ownerId !== user.id || incomingShortage.branchId !== branchScope.actionBranchId
      || !branchScope.selectedBranchSet.has(incomingShortage.branchId) || !can('purchases.view') || !can('purchases.manage')
      || modalOpen || !!viewModal || rawModalOpen || purchaseSaving || scanCreating || !!unresolvedPurchase || !!pendingCreate || purchaseStorageUnavailable) {
      rejectShortageDraft(); return;
    }
    if (!metaReady) { if (metaKey && metaFailed === metaKey) rejectShortageDraft(); return; }
    const warehouse = warehouses.find((w) => w.id === incomingShortage.warehouseId
      && w.branch_id === incomingShortage.branchId && w.is_active === true);
    if (!warehouse || !suppliers.some((supplier) => supplier.branch_id === incomingShortage.branchId)) { rejectShortageDraft(); return; }
    const draftLines: PurchaseFormItem[] = [];
    for (const shortage of incomingShortage.lines) {
      const raw = rawMaterials.find((m) => m.id === shortage.rawMaterialId && m.branch_id === incomingShortage.branchId);
      if (!raw || raw.unit_id !== shortage.unitId || !rawUnits.some((unit) => unit.id === shortage.unitId)
        || !(raw.unit?.symbol || raw.unit?.name)) { rejectShortageDraft(); return; }
      const stockUnit = purchaseUnitOptions(raw.id)[0]?.value;
      if (!stockUnit) { rejectShortageDraft(); return; }
      draftLines.push({ line_type: 'raw', product_id: '', raw_material_id: raw.id,
        unit_name: stockUnit, quantity: shortage.quantity, unit_cost: 0, priceStatus: 'manual' });
    }
    const draft = {
      supplier_id: '', warehouse_id: warehouse.id, branch_id: incomingShortage.branchId, payment_method: 'cash', notes: '',
    } satisfies typeof form;
    if (!guardPurchase({ warehousesCount: warehouses.length, suppliersCount: suppliers.length, productsCount: products.length,
      rawMaterialsCount: rawMaterials.length, formData: { form: draft, lineItems: draftLines } })) {
      rejectShortageDraft(); return;
    }
    currentCreateOperation.current = null;
    retireEditRead();
    setEditingPurchase(null);
    setShortageScope(incomingShortage);
    setForm(draft);
    setLineItems(draftLines);
    setModalOpen(true);
    shortageReceiver.current?.accept();
    setIncomingShortage(null);
    removeShortageNonce();
    // Scope and metadata changes are rechecked above before this one-use draft opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingShortage, user?.id, branchScope.actionBranchId, branchScope.scopeKey, metaReady, metaKey, metaFailed,
    modalOpen, viewModal, rawModalOpen, purchaseSaving, scanCreating, unresolvedPurchase, pendingCreate, purchaseStorageUnavailable,
    suppliers, warehouses, rawMaterials, rawUnits, can('purchases.view'), can('purchases.manage')]);

  useEffect(() => { if (!modalOpen) setShortageScope(null); }, [modalOpen]);

  const selectRawMaterial = (id: string, index?: number) => {
    const branchId = form.branch_id;
    const material = formRawMaterials.find((candidate) => candidate.id === id);
    if (id && !material) return;
    if (index === undefined && (!material || selectedRawIds.has(id))) return;
    if (index !== undefined && lineItems[index]?.raw_material_id === id) return;
    const ticket = ++priceSequence.current;
    const rawFields: Partial<PurchaseFormItem> = {
      line_type: 'raw',
      raw_material_id: id,
      product_id: '',
      unit_name: purchaseUnitOptions(id)[0]?.value || rawUnitName(id),
      unit_cost: 0,
      priceTicket: id && canReadApprovedPrice ? ticket : undefined,
      priceStatus: id ? (canReadApprovedPrice ? 'pending' : 'manual') : undefined,
    };
    setLineItems((current) => {
      if (index !== undefined) return current.map((line, n) => n === index ? { ...line, ...rawFields } : line);
      if (current.some((line) => line.line_type === 'raw' && line.raw_material_id === id)) return current;
      const next = { ...EMPTY_LINE, ...rawFields, quantity: 0 };
      if (current.length === 1 && !current[0].product_id && !current[0].raw_material_id) return [next];
      return [...current, next];
    });
    if (!id || !canReadApprovedPrice || !branchId) return;
    const scopeAtSelection = purchasePriceScope.current;
    const finish = (price: number | null, failed: boolean) => {
      if (purchasePriceScope.current !== scopeAtSelection) return;
      setLineItems((current) => current.map((line) => line.priceTicket === ticket && line.raw_material_id === id
        ? { ...line, unit_cost: price ?? 0, priceTicket: undefined, priceStatus: failed ? 'manual' : undefined }
        : line));
    };
    void lookupPurchasePrice(user?.id ?? '', branchId, id).then(
      (price) => finish(price, false),
      () => finish(null, true),
    );
  };

  const rawQuantityInputs = () => Array.from(lineGrid.current?.querySelectorAll<HTMLInputElement>('[data-purchase-raw-quantity]') ?? []);
  const focusRawQuantity = (input?: HTMLInputElement) => { input?.focus(); input?.select(); };
  const moveRawQuantity = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const inputs = rawQuantityInputs();
    const from = inputs.indexOf(event.currentTarget);
    if (from < 0) return;
    event.preventDefault();
    focusRawQuantity(inputs[from + (event.key === 'ArrowDown' ? 1 : -1)]);
  };

  const openInlineRaw = (lineIndex: number) => {
    if (!can('raw_materials.manage')) return;
    setRawTargetLine(lineIndex);
    setRawForm({ code: '', name: '', unit_id: '' });
    setRawModalOpen(true);
  };

  const saveInlineRaw = async () => {
    if (!can('raw_materials.manage')) {
      show(lang === 'ar' ? 'لا تملك صلاحية إدارة الخامات' : 'Raw-material manage permission is required', 'error');
      return;
    }
    if (!rawForm.code.trim() || !rawForm.name.trim() || !rawForm.unit_id) {
      show(lang === 'ar' ? 'الكود واسم الخامة ووحدة القياس مطلوبة' : 'Code, raw-material name, and measurement unit are required', 'error');
      return;
    }
    if (!formMetaReady) {
      show(lang === 'ar' ? 'انتظر تحميل بيانات فرع الفاتورة أولًا' : 'Wait for the invoice branch data first', 'error');
      return;
    }

    const payload = {
      code: rawForm.code.trim(),
      name: rawForm.name.trim(),
      unit_id: rawForm.unit_id,
      category: null,
      min_stock: 0,
      default_cost: 0,
      description: null,
      branch_id: form.branch_id,
      is_active: true,
    };
    const { data, error: rawError } = await supabase.from('raw_materials').insert(payload).select('*').single();
    if (rawError) { show(rawError, 'error'); return; }

    const created = data as RawMaterial;
    const selectedUnit = rawUnits.find((unit) => unit.id === rawForm.unit_id);
    const createdWithUnit = {
      ...created,
      unit: selectedUnit ? { ...selectedUnit } : undefined,
    } as RawMaterial;
    setRawMaterials((current) => [...current, createdWithUnit].sort((a, b) => a.name.localeCompare(b.name)));

    if (rawTargetLine !== null) {
      const unitName = selectedUnit?.symbol || selectedUnit?.name || 'وحدة';
      setLineItems((current) => current.map((line, idx) => idx === rawTargetLine
        ? { ...line, line_type: 'raw', raw_material_id: created.id, product_id: '', unit_name: unitName, unit_cost: 0, priceTicket: undefined, priceStatus: undefined }
        : line));
    }
    await logAudit('create', 'raw_materials', created.id, { unit_id: rawForm.unit_id, source: 'purchase_invoice' });
    setRawModalOpen(false);
    setRawTargetLine(null);
    show(lang === 'ar' ? 'تم إنشاء الخامة وإضافتها للفاتورة' : 'Raw material created and selected', 'success');
  };


  async function createScannedCatalogItem(input: ImageCatalogCreateInput): Promise<ScanCatalogItem | null> {
    const scope = scanScopeKey, branch = form.branch_id;
    if (!scope || scanScope.current !== scope || scanCreateLock.current || purchaseSaving ||
        unresolvedPurchaseRef.current || !branchScope.selectedBranchSet.has(branch) ||
        !can('purchases.manage') || !can(input.type === 'raw' ? 'raw_materials.manage' : 'products.create')) return null;
    const code = input.code.trim(), name = input.name.trim();
    const validCode = /^[\p{L}\p{N}._/-]{1,64}$/u.test(code);
    if (!validCode || !name || name.length > 200) return null;
    const unit = input.unit.trim();
    const rawUnit = rawUnits.find(u => u.id === input.unitId);
    const salePrice = Number(input.salePrice);
    if (input.type === 'raw' ? !rawUnit : (!unit || unit.length > 50 ||
      !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(input.salePrice.trim()) || !Number.isFinite(salePrice) || salePrice < 0)) return null;
    const codeKey = JSON.stringify([user?.id, branch, input.type, code]);
    if (unconfirmedScanCodes.current.has(codeKey)) return null;
    scanCreateLock.current = true;
    setScanCreating(true);
    let dispatched = false;
    try {
      // Use branch-scoped exact lookups, including inactive codes. The
      // existing native product creation contract does not yet serialize
      // concurrent code creation across all client entry points.
      const matches = input.type === 'raw'
        ? [await supabase.from('raw_materials').select('id').eq('branch_id', branch).eq('code', code).limit(1)]
        : await Promise.all([
          supabase.from('products').select('id').eq('branch_id', branch).eq('sku', code).limit(1),
          supabase.from('products').select('id').eq('branch_id', branch).eq('barcode', code).limit(1),
        ]);
      if (scanScope.current !== scope || matches.some(r => r.error)) return null;
      if (matches.some(r => (r.data || []).length > 0)) {
        show(lang === 'ar' ? 'الكود موجود بالفعل. اختر الصنف من القائمة بدل إنشاء نسخة أخرى.' : 'This code exists. Select the existing item rather than creating a duplicate.', 'warning');
        return null;
      }
      dispatched=true;
      const result = input.type==='raw'
        ? await api.catalog.createRawMaterial({p_code:code,p_name:name,p_unit_id:rawUnit!.id,p_branch_id:branch,p_is_active:true,p_default_cost:0,p_min_stock:0})
        : await api.catalog.createProductOperational({
          p_product:{p_name:name,p_branch_id:branch,p_sku:code,p_barcode:null,p_product_type:'ready',p_is_active:true,
            p_sale_price:salePrice,p_cost_price:0,p_wholesale_price:0,p_units:[{unit_name:unit,conversion_factor:1,is_base:true,sale_price:salePrice,cost_price:0}]},
          p_items:[],
        });
      if (result.error) {
        if (!purchaseErrorConfirmsRejection(result.error)) unconfirmedScanCodes.current.add(codeKey);
        return null;
      }
      if (!result.data?.success) return null;
      const created = input.type==='raw'?('raw_material_id' in result.data?result.data.raw_material_id:null):('product_id' in result.data?result.data.product_id:null);
      if (!created || (result.data.branch_id && result.data.branch_id!==branch) || scanScope.current!==scope) {
        unconfirmedScanCodes.current.add(codeKey);return null;
      }
      if (input.type==='raw') {
        const read=await supabase.from('raw_materials').select('id,branch_id,name,code,unit_id,unit:measurement_units!raw_materials_unit_id_fkey(name,symbol)').eq('id',created).eq('branch_id',branch).eq('is_active',true).maybeSingle();
        const material=read.data as unknown as RawMaterialOption|null;
        if (read.error||!material||material.id!==created||material.branch_id!==branch||material.code!==code||material.unit_id!==rawUnit!.id||scanScope.current!==scope) {
          unconfirmedScanCodes.current.add(codeKey);return null;
        }
        setRawMaterials(current=>[...current.filter(v=>v.id!==material.id),material].sort((a,b)=>a.name.localeCompare(b.name)));
        return {key:'raw:'+material.id,type:'raw',id:material.id,name:material.name,code:material.code,units:[rawUnit!.symbol||rawUnit!.name]};
      }
      const read=await supabase.from('products').select('id,branch_id,name,sku,barcode').eq('id',created).eq('branch_id',branch).eq('is_active',true).maybeSingle();
      const product=read.data;
      if (read.error||!product||product.id!==created||product.branch_id!==branch||product.sku!==code||scanScope.current!==scope) {
        unconfirmedScanCodes.current.add(codeKey);return null;
      }
      setProducts(current=>[...current.filter(v=>v.id!==product.id),product].sort((a,b)=>a.name.localeCompare(b.name)));
      void invalidatePosCatalogCache(branch).catch(()=>{});
      return {key:'product:'+product.id,type:'product',id:product.id,name:product.name,code:product.sku,barcode:product.barcode,units:[unit]};
    } catch {
      if(dispatched)unconfirmedScanCodes.current.add(codeKey);
      return null;
    } finally {scanCreateLock.current=false;setScanCreating(false);}
  }

  function appendScannedBatch(lines:ScannedPurchaseLine[]):boolean {
    if (!formMetaReady || !metaKey || !scanScopeKey || scanScope.current!==scanScopeKey ||
      !branchScope.selectedBranchSet.has(form.branch_id) || !can('purchases.manage') || scanCreateLock.current ||
      purchaseSaving || editingPurchase || unresolvedPurchase || pendingCreate || purchaseStorageUnavailable || !lines.length || lines.length > 200) return false;
    // Validate ALL rows on the same live branch before changing the draft.
    if (lines.some(line => (line.line_type === 'product' ? !products.some(item => item.id === line.product_id) :
      !formRawMaterials.some(item => item.id === line.raw_material_id) ||
      !purchaseUnitOptions(line.raw_material_id).some(option => option.value === line.unit_name)) ||
      !Number.isFinite(line.quantity) || line.quantity <= 0 || !Number.isFinite(line.unit_cost) || line.unit_cost < 0 ||
      !Number.isFinite(line.quantity * line.unit_cost) || !line.unit_name.trim() || line.unit_name.length>50)) return false;
    setLineItems(current => {
      const onlyDefault = current.length === 1 && !current[0].product_id && !current[0].raw_material_id &&
        current[0].quantity === EMPTY_LINE.quantity && current[0].unit_cost === EMPTY_LINE.unit_cost &&
        current[0].unit_name === EMPTY_LINE.unit_name && current[0].line_type === EMPTY_LINE.line_type;
      return [...(onlyDefault ? [] : current),...lines];
    });
    return true;
  }

  const save = async () => {
    if (scanCreateLock.current || purchaseSaveLock.current || unresolvedPurchaseRef.current || !recoveryKey || purchaseStorageUnavailable || !formMetaReady) return;
    try { if (readPurchaseSave(recoveryKey)) return; }
    catch { show(storageError, 'error'); return; }
    let dispatchedReference: string | null = null;
    const markUnconfirmed = (reference: string) => {
      if (editingPurchase) {
        unresolvedPurchaseRef.current = reference;
        setUnresolvedPurchase(reference);
      }
      show(lang === 'ar'
        ? `نتيجة حفظ فاتورة ${reference} غير مؤكدة. راجع سجل المشتريات قبل تكرار العملية.`
        : `Saving invoice ${reference} is unconfirmed. Check the purchase register before retrying.`, 'warning');
      reloadPurchases();
    };
    try {
      await savePurchase(() => {
        purchaseSaveLock.current = true;
        setPurchaseSaving(true);
      }, reference => { dispatchedReference = reference; }, markUnconfirmed);
    } catch {
      if (dispatchedReference) markUnconfirmed(dispatchedReference);
      else show(lang === 'ar' ? 'تعذر تجهيز الفاتورة. لم يُرسل طلب حفظ.' : 'The invoice could not be prepared. No save was sent.', 'error');
    } finally {
      purchaseSaveLock.current = false;
      setPurchaseSaving(false);
    }
  };

  const savePurchase = async (onStart: () => void, onDispatch: (reference: string) => void, markUnconfirmed: (reference: string) => void) => {
    if (shortageScope && (shortageScope.ownerId !== user?.id || shortageScope.branchId !== form.branch_id
      || shortageScope.branchId !== branchScope.actionBranchId || shortageScope.warehouseId !== form.warehouse_id
      || !can('purchases.view') || !can('purchases.manage'))) {
      show(lang === 'ar' ? 'تغير نطاق مسودة النقص. أعد فتحها من البيع؛ لم يُرسل الحفظ.' : 'The shortage draft scope changed. Reopen it from POS; no save was sent.', 'error');
      return;
    }
    // Legacy materials can lack unit_id. Fail before requesting a new
    // invoice number, before writing the protected attempt, and before any
    // conversion using the display-only unit fallback. Never guess a unit.
    for (const line of lineItems) {
      if (line.line_type !== 'raw' || !line.raw_material_id || line.quantity <= 0) continue;
      const raw = rawMaterials.find(item => item.id === line.raw_material_id && item.branch_id === form.branch_id);
      if (!raw) {
        show(lang === 'ar' ? 'تعذر التحقق من الخامة في فرع الفاتورة. حدّث الصفحة وراجع البند قبل الحفظ.' : 'Could not verify the material in the invoice branch. Refresh and review the line before saving.', 'error');
        return;
      }
      if (!raw.unit_id || !(raw.unit?.symbol || raw.unit?.name)) {
        show(lang === 'ar'
          ? `وحدة التخزين لخامة «${raw.name}» غير محددة أو غير متاحة. راجع تعريف الخامة مع مسؤول المخزون؛ لم يُرسل طلب حفظ.`
          : `The stock unit for “${raw.name}” is missing or unavailable. Review its setup with the inventory manager; no save was sent.`, 'error');
        return;
      }
    }
    if (lineItems.some((line) => line.line_type === 'raw' && line.raw_material_id && line.quantity > 0 && line.priceStatus)) {
      show(lang === 'ar' ? 'انتظر السعر المعتمد أو أدخل سعر الفاتورة يدويًا.' : 'Wait for the approved price or enter the invoice price manually.', 'error');
      return;
    }
    const allowed = guardPurchase({
      warehousesCount: warehouses.length,
      suppliersCount: suppliers.length,
      productsCount: products.length,
      rawMaterialsCount: rawMaterials.length,
      formData: { form, lineItems },
    });
    if (!allowed) return;

    const validItems = lineItems.filter((l) => (l.line_type === 'product' ? l.product_id : l.raw_material_id) && l.quantity > 0);
    if (!form.supplier_id) { show(t('required') + ': ' + t('supplier'), 'error'); return; }
    if (validItems.length === 0) { show(t('required') + ': ' + t('addProduct'), 'error'); return; }
    const hasProductLines = validItems.some((l) => l.line_type === 'product');
    if (hasProductLines && !form.warehouse_id) { show(t('required') + ': ' + t('warehouse'), 'error'); return; }

    const totalValue = validItems.reduce((s, i) => s + i.quantity * i.unit_cost, 0);
    const rpcItems = validItems.map((i) => ({
      ...(i.line_type === 'raw' ? { raw_material_id: i.raw_material_id } : { product_id: i.product_id }),
      unit_name: i.unit_name || (i.line_type === 'raw' ? rawUnitName(i.raw_material_id) : 'piece'),
      quantity: i.quantity,
      unit_cost: i.unit_cost,
    }));

    onStart();
    if (editingPurchase) {
      onDispatch(editingPurchase.invoice_number);
      const { data, error: updateError } = await api.trade.updatePurchase({
        p_purchase_id: editingPurchase.id,
        p_supplier_id: form.supplier_id,
        p_warehouse_id: form.warehouse_id || null,
        p_subtotal: totalValue,
        p_discount_amount: 0,
        p_tax_amount: 0,
        p_total: totalValue,
        p_paid_amount: totalValue,
        p_payment_method: form.payment_method,
        p_notes: form.notes,
        p_items: rpcItems,
      });
      if (updateError && !purchaseErrorConfirmsRejection(updateError)) { markUnconfirmed(editingPurchase.invoice_number); return; }
      if (updateError) {
        const fifoMessage = purchaseReturnFailureMessage(
          { error: updateError.message, detail: updateError.details },
          lang === 'ar' ? 'ar' : 'en',
        );
        if (fifoMessage) { show(fifoMessage, 'error'); return; }
        const handled = interceptDbError(updateError, 'purchase_create', 'تعديل فاتورة مشتريات', 'Edit Purchase Invoice', { purchaseId: editingPurchase.id, form, lineItems });
        if (!handled) show(updateError, 'error');
        return;
      }
      const result = data as RpcResult | null;
      if (!result || typeof result.success !== 'boolean') { markUnconfirmed(editingPurchase.invoice_number); return; }
      if (!result.success) {
        show(purchaseReturnFailureMessage(result, lang === 'ar' ? 'ar' : 'en') || result || t('error'), 'error');
        return;
      }
      void logAudit('update', 'purchases', result.purchase_id || editingPurchase.id, { previous_purchase_id: editingPurchase.id, total: totalValue });
      show(lang === 'ar' ? 'تم تعديل فاتورة المشتريات بأمان' : 'Purchase invoice updated safely', 'success');
      setEditingPurchase(null);
      setModalOpen(false);
      reloadPurchases();
      return;
    }

    const { data: serialRes, error: serialError } = await api.trade.nextDocumentNumber({ p_type: 'purchase' });
    if (serialError || !serialRes?.success) {
      const handled = interceptDbError(serialError, 'purchase_create', 'تسجيل مشتريات', 'Create Purchase Invoice', { form, lineItems });
      if (!handled) {
        show(serialError ?? serialRes ?? t('error'), 'error');
      }
      return;
    }
    const invoiceNumber = (serialRes as { number?: string }).number || generateInvoiceNumber('PUR');

    if (!user?.id || !recoveryKey || !form.branch_id) return;
    const attempt = { operationId: crypto.randomUUID(), branchId: form.branch_id, invoiceNumber };
    try {
      if (!rememberPurchaseSave(recoveryKey, attempt)) { refreshRecovery((n) => n + 1); return; }
    } catch { show(storageError, 'error'); return; }
    currentCreateOperation.current = attempt.operationId;
    refreshRecovery((n) => n + 1);
    onDispatch(invoiceNumber);
    const { data: result, error } = await api.trade.guardPurchaseSave({
      p_operation_id: attempt.operationId,
      p_actor_id: user.id,
      p_branch_id: attempt.branchId,
      p_invoice_number: invoiceNumber,
      p_action: 'submit',
      p_input: {
        supplier_id: form.supplier_id,
        warehouse_id: form.warehouse_id || null,
        subtotal: totalValue,
        discount_amount: 0,
        tax_amount: 0,
        total: totalValue,
        paid_amount: form.payment_method === 'credit' ? 0 : totalValue,
        payment_method: form.payment_method,
        notes: form.notes,
        items: rpcItems,
      },
    });
    if (error || !result || (result.status !== 'rejected' && result.status !== 'cancelled' &&
      !(result.status === 'posted' && result.purchase_id && result.invoice_number === invoiceNumber))) {
      markUnconfirmed(invoiceNumber);
      return;
    }
    clearCreateAttempt(attempt);
    if (result.status !== 'posted') {
      if (result.status === 'cancelled') { show(cancelledMessage, 'warning'); return; }
      const handled = interceptDbError(result.detail || result.error, 'purchase_create', 'تسجيل مشتريات', 'Create Purchase Invoice', { form, lineItems });
      if (!handled) show(result.detail || result.error || t('error'), 'error');
      return;
    }
    void logAudit('create', 'purchases', result.purchase_id, { invoice: invoiceNumber, total: totalValue });
    show(t('saveSuccess'), 'success');
    setModalOpen(false);
    reloadPurchases();
  };

  const storageError = lang === 'ar'
    ? 'تعذّر الوصول لسجل المحاولات. لم يُرسل طلب حفظ جديد.'
    : 'Recovery storage is unavailable. No new save was sent.';
  const cancelledMessage = lang === 'ar'
    ? 'الفاتورة لم تتسجل والمحاولة القديمة اتقفلت. راجع البنود قبل الحفظ من جديد.'
    : 'The invoice was not saved and the old attempt was closed. Review the items before saving again.';

  function clearCreateAttempt(attempt: NonNullable<typeof pendingCreate>) {
    if (!recoveryKey) return;
    try { forgetPurchaseSave(recoveryKey, attempt); }
    catch { /* The result remains recoverable from the server. */ }
    refreshRecovery((n) => n + 1);
  }

  async function resolveCreateAttempt() {
    if (!user?.id || !recoveryKey || purchaseSaveLock.current) return;
    purchaseSaveLock.current = true;
    setPurchaseSaving(true);
    try {
      const attempt = readPurchaseSave(recoveryKey);
      if (!attempt || !branchScope.selectedBranchIds.includes(attempt.branchId)) return;
      const { data, error } = await api.trade.guardPurchaseSave({
        p_operation_id: attempt.operationId,
        p_actor_id: user.id,
        p_branch_id: attempt.branchId,
        p_invoice_number: attempt.invoiceNumber,
        p_action: 'resolve',
      });
      if (!error && data?.status === 'posted' && data.purchase_id && data.invoice_number === attempt.invoiceNumber) {
        clearCreateAttempt(attempt);
        // Do not discard an unrelated invoice being edited.
        if (!editingPurchase && currentCreateOperation.current === attempt.operationId) setModalOpen(false);
        show(lang === 'ar' ? 'الفاتورة مسجلة: ' + attempt.invoiceNumber : 'Invoice recorded: ' + attempt.invoiceNumber, 'success');
      } else if (!error && (data?.status === 'cancelled' || data?.status === 'rejected')) {
        clearCreateAttempt(attempt);
        show(data.status === 'rejected' && data.error ? cancelledMessage + ' (' + data.error + ')' : cancelledMessage, 'warning');
      } else {
        show(lang === 'ar' ? 'لسه ما اتأكدناش من النتيجة. ما تحفظش الفاتورة تاني.' : 'Save is still unconfirmed. Do not submit it again.', 'warning');
        return;
      }
      reloadPurchases();
    } catch {
      show(lang === 'ar' ? 'تعذّر التحقق. ما تحفظش الفاتورة تاني.' : 'Could not verify the attempt. Do not submit it again.', 'warning');
    } finally {
      purchaseSaveLock.current = false;
      setPurchaseSaving(false);
    }
  }

  const canResolveHere = !!pendingCreate && branchScope.selectedBranchIds.includes(pendingCreate.branchId);
  const purchaseRecovery = pendingCreate ? (
    <div className="rounded-lg border border-ui-warning/40 bg-ui-warning-soft p-3 text-sm text-ui-text space-y-2">
      <p role={purchaseSaving ? 'status' : 'alert'}>{canResolveHere
        ? (lang === 'ar' ? 'حفظ ' + pendingCreate.invoiceNumber + ' غير مؤكد. تحقّق قبل التكرار.' : 'Saving ' + pendingCreate.invoiceNumber + ' is unconfirmed. Check before retrying.')
        : (lang === 'ar' ? 'في فاتورة غير مؤكدة. افتح فرع الفاتورة عشان تراجع المحاولة.' : 'A purchase is unconfirmed. Select its branch to check the attempt.')}</p>
      {canResolveHere && <Button variant="secondary" busy={purchaseSaving} busyLabel={lang === 'ar' ? 'جارٍ التحقق…' : 'Checking…'} disabled={purchaseSaving} onClick={() => void resolveCreateAttempt()}>
        {lang === 'ar' ? 'تحقّق وأغلق المحاولة لو الفاتورة ما اتسجلتش' : 'Check and close attempt if invoice was not saved'}
      </Button>}
    </div>
  ) : null;

  const closePurchaseView = () => {
    retireEditRead();
    purchaseViewRevision.current++;
    setViewModal(null);
  };

  const viewPurchase = async (p: Purchase) => {
    retireEditRead();
    const revision = ++purchaseViewRevision.current;
    setViewItems([]);
    setPurchaseViewStatus('loading');
    setViewModal(p);
    try {
      const { data, error } = await supabase.from('purchase_items').select('*, product:products(name), raw_material:raw_materials(name)').eq('purchase_id', p.id);
      if (purchaseViewRevision.current !== revision) return;
      if (error) { setPurchaseViewStatus('error'); return; }
      setViewItems((data || []).map((i: Record<string, unknown>) => ({
        name: (i.product as { name: string })?.name || (i.raw_material as { name: string })?.name || '-',
        quantity: Number(i.quantity),
        unit_name: String(i.unit_name || ''),
        unit_cost: Number(i.unit_cost),
        total: Number(i.total),
      })));
      setPurchaseViewStatus('ready');
    } catch {
      if (purchaseViewRevision.current === revision) setPurchaseViewStatus('error');
    }
  };

  const handleExport = async () => {
    const all = await fetchAllPurchases();
    const labels = await fetchMovementActors('purchases', all.map(p => p.id)).catch(() => new Map());
    exportToExcel(all.map((p) => ({
      PurchasedBy: movementActorLabel(labels, p.id, 'buyer_id', lang === 'ar'),
      ApprovedBy: movementActorLabel(labels, p.id, 'approved_by', lang === 'ar'),
      Invoice: p.invoice_number,
      Date: formatDate(p.created_at, lang),
      Supplier: (p as Purchase & { supplier?: Supplier }).supplier?.name || '',
      Payment: purchasePaymentLabel(p.payment_method, lang as 'ar' | 'en'),
      Total: p.total,
      Paid: Number(p.paid_amount || 0),
      Returned: Number(p.returned_amount || 0),
      SupplierOutstanding: supplierOutstanding(p.total, p.paid_amount, p.returned_amount),
      Status: purchaseStatusLabel(p.status),
    })), showAuditRevisions ? 'purchase-audit-revisions' : 'purchases');
  };

  const changeOrderStatus = async (p: Purchase, status: string) => {
    const { data, error: err } = await api.procurement.updatePurchaseOrderStatus({ p_purchase_id: p.id, p_status: status });
    if (err) { show(err, 'error'); return; }
    const result = data as RpcResult | null;
    if (!result?.success) { show(result ?? t('error'), 'error'); return; }
    show(t('saveSuccess'), 'success');
    reloadPurchases();
  };

  const deletePurchase = async (p: Purchase) => {
    const confirmed = window.confirm(
      lang === 'ar'
        ? `${p.status === 'returned' ? 'حذف الفاتورة المرتجعة' : 'حذف فاتورة الشراء'} ${p.invoice_number} نهائيًا؟`
        : `Permanently delete ${p.status === 'returned' ? 'returned ' : ''}purchase invoice ${p.invoice_number}?`
    );
    if (!confirmed) return;

    if (p.status === 'submitted') {
      const { data, error: err } = await api.procurement.updatePurchaseOrderStatus({ p_purchase_id: p.id, p_status: 'cancelled' });
      if (err) { show(err, 'error'); return; }
      const result = data as RpcResult | null;
      if (!result?.success) { show(result ?? t('error'), 'error'); return; }
    } else {
      const { data, error: err } = await api.trade.deletePurchase({ p_purchase_id: p.id });
      if (err) { show(err, 'error'); return; }
      const result = data as RpcResult | null;
      if (!result?.success) { show(result ?? t('error'), 'error'); return; }
    }

    show(lang === 'ar' ? 'تم حذف فاتورة الشراء' : 'Purchase invoice deleted', 'success');
    if (viewModal?.id === p.id) setViewModal(null);
    reloadPurchases();
  };

  const reversePurchase = async (p: Purchase) => {
    const confirmed = window.confirm(
      lang === 'ar'
        ? `سيتم عمل مرتجع كامل للفاتورة ${p.invoice_number} وعكس المخزون والأثر المحاسبي. هل تريد المتابعة؟`
        : `This will fully return ${p.invoice_number} and reverse its inventory/accounting impact. Continue?`
    );
    if (!confirmed) return;

    const reason = window.prompt(
      lang === 'ar' ? 'سبب إلغاء/عكس فاتورة الشراء:' : 'Reason for reversing this purchase invoice:',
      lang === 'ar' ? 'إلغاء فاتورة شراء' : 'Purchase invoice reversal'
    );
    if (reason === null) return;

    const { data, error: err } = await api.trade.processPurchaseReturn({
      p_purchase_id: p.id,
      p_items: null,
      p_reason: reason.trim() || (lang === 'ar' ? 'إلغاء فاتورة شراء' : 'Purchase invoice reversal'),
    });
    if (err) {
      show(purchaseReturnFailureMessage(
        { error: err.message, detail: err.details },
        lang === 'ar' ? 'ar' : 'en',
      ) || err.message, 'error');
      return;
    }
    const result = data as RpcResult | null;
    if (!result?.success) {
      show(purchaseReturnFailureMessage(result, lang === 'ar' ? 'ar' : 'en') || result || t('error'), 'error');
      return;
    }

    show(lang === 'ar' ? 'تم عكس فاتورة الشراء بالكامل' : 'Purchase invoice fully reversed', 'success');
    if (viewModal?.id === p.id) setViewModal(null);
    reloadPurchases();
  };

  const canReversePurchase = can('purchases.manage');
  const purchaseStatusLabel = (status: string) => {
    const labels: Record<string, { ar: string; en: string }> = {
      draft: { ar: 'مسودة', en: 'Draft' },
      submitted: { ar: 'مرسلة', en: 'Submitted' },
      approved: { ar: 'معتمدة', en: 'Approved' },
      partial: { ar: 'استلام جزئي', en: 'Partial' },
      completed: { ar: 'مكتملة', en: 'Completed' },
      cancelled: { ar: 'ملغاة', en: 'Cancelled' },
      returned: { ar: 'مرتجع', en: 'Returned' },
    };
    return labels[status]?.[lang === 'ar' ? 'ar' : 'en'] || status;
  };

  const actors = useMovementActors('purchases', items);
  const columns: Column<Purchase>[] = [
    { key: 'invoice_number', mobilePriority: true, header: t('invoice'), render: (p) => <span className="font-medium text-ui-text">{p.invoice_number}</span> },
    { key: 'supplier', mobilePriority: true, header: t('supplier'), render: (p) => (p as Purchase & { supplier?: Supplier }).supplier?.name || '-' },
    { key: 'created_at', header: t('date'), render: (p) => formatDate(p.created_at, lang) },
    { key: 'total', mobilePriority: true, header: t('total'), render: (p) => <span className="font-semibold text-ui-text">{formatCurrency(p.total, currency, lang)}</span> },
    { key: 'supplier_outstanding', header: lang === 'ar' ? 'مستحق للمورد' : 'Supplier outstanding', render: (p) => {
      const outstanding = supplierOutstanding(p.total, p.paid_amount, p.returned_amount);
      return <span className={outstanding > 0 ? 'font-semibold text-ui-warning' : 'text-ui-subtle'}>{formatCurrency(outstanding, currency, lang)}</span>;
    }},
    { key: 'status', mobilePriority: true, header: t('status'), render: (p) => <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.status === 'returned' ? 'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300' : 'bg-ui-success-soft text-ui-success'}`}>{purchaseStatusLabel(p.status)}</span> },
    { key: 'branch', header: t('branch'), render: (p) => <BranchBadge name={branches.find((b) => b.id === p.branch_id)?.name || '-'} /> },
    { ...actors.column('buyer_id', lang === 'ar' ? 'منفّذ الشراء' : 'Purchased by', lang === 'ar'), mobilePriority: false },
    { ...actors.column('approved_by', lang === 'ar' ? 'اعتمد الشراء' : 'Approved by', lang === 'ar'), mobilePriority: false },
    { key: 'actions', header: t('actions'), render: (p) => (
      <div className="flex items-center gap-1 justify-end">
        {p.status === 'draft' && can('purchases.manage') && (
          <button title={t('submitOrder')} onClick={() => changeOrderStatus(p, 'submitted')} className="ui-icon-action ui-icon-action-info"><Send className="w-4 h-4" /></button>
        )}
        {p.status === 'submitted' && can('purchases.manage') && (
          <button title={t('approveOrder')} onClick={() => changeOrderStatus(p, 'approved')} className="p-1.5 rounded-md hover:bg-ui-success-soft text-ui-success"><Check className="w-4 h-4" /></button>
        )}
        {['draft', 'submitted'].includes(p.status) && can('purchases.manage') && (
          <button title={t('cancel')} onClick={() => changeOrderStatus(p, 'cancelled')} className="p-1.5 rounded-md hover:bg-ui-page-alt dark:hover:bg-ui-page-alt text-ui-subtle"><X className="w-4 h-4" /></button>
        )}
        {['approved', 'submitted', 'partial'].includes(p.status) && can('purchases.receiving') && (
          <button title={t('receive')} onClick={() => navigate(`/purchases/receiving?purchaseId=${encodeURIComponent(p.id)}`)} className="p-1.5 rounded-md hover:bg-purple-50 dark:hover:bg-purple-900/20 text-purple-500"><PackageOpen className="w-4 h-4" /></button>
        )}
        {p.status === 'completed' && can('purchases.manage') && (
          <button
            title={lang === 'ar' ? 'تعديل فاتورة المشتريات' : 'Edit purchase invoice'}
            onClick={(e) => { e.stopPropagation(); void openEdit(p); }}
            className="ui-icon-action ui-icon-action-info"
          >
            <Edit2 className="w-4 h-4" />
          </button>
        )}
        {!showAuditRevisions && ['draft', 'submitted', 'cancelled', 'returned'].includes(p.status) && can('purchases.delete') && (
          <button
            title={lang === 'ar' ? (p.status === 'returned' ? 'حذف الفاتورة المرتجعة' : 'حذف فاتورة الشراء') : (p.status === 'returned' ? 'Delete returned purchase invoice' : 'Delete purchase invoice')}
            onClick={(e) => { e.stopPropagation(); void deletePurchase(p); }}
            className="ui-icon-action ui-icon-action-danger"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
        {p.status === 'completed' && canReversePurchase && (
          <button
            title={lang === 'ar' ? 'إلغاء/عكس فاتورة الشراء' : 'Reverse purchase invoice'}
            onClick={(e) => { e.stopPropagation(); void reversePurchase(p); }}
            className="p-1.5 rounded-md hover:bg-amber-50 dark:hover:bg-amber-900/20 text-amber-600"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        )}
        <button type="button" aria-label={lang === 'ar' ? 'عرض الفاتورة' : 'View invoice'} onClick={(event) => { event.stopPropagation(); void viewPurchase(p); }} className="ui-icon-action ui-icon-action-info"><Eye className="w-4 h-4" /></button>
      </div>
    )},
  ];

  return (
    <DesignSurface testId="purchases-page">
      <DesignPageHeader
        title={t('purchases')}
        primaryAction={can('purchases.manage') && (
          <Button size="sm" onClick={openAdd} disabled={!metaReady || !!pendingCreate || !!unresolvedPurchase || purchaseStorageUnavailable} title={t('add')}>
            <Plus className="h-4 w-4" aria-hidden="true" /> <span className="sr-only sm:not-sr-only">{t('add')}</span>
          </Button>
        )}
        actions={<Button variant="outline" size="sm" onClick={handleExport}><Download className="w-4 h-4" /> {t('exportExcel')}</Button>}
      />

      {!modalOpen && purchaseRecovery}
      {!modalOpen && purchaseStorageUnavailable && <p role="alert">{storageError}</p>}
      {!modalOpen && !metaReady && <div className="flex flex-wrap gap-2 items-center text-sm text-ui-muted" role="status">
        {metaKey && metaFailed === metaKey ? <>
          {lang === 'ar' ? 'تعذر تحميل بيانات الفرع اللازمة للفاتورة.' : 'Could not load the branch invoice options.'}
          <Button size="sm" variant="outline" onClick={() => void loadMeta()}>{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}</Button>
        </> : (lang === 'ar' ? 'جارٍ تجهيز بيانات الفرع…' : 'Preparing branch data…')}
      </div>}
      {!history.unlimited && (
        <div className="mb-3 rounded-xl border border-ui-warning/30 bg-ui-warning-soft px-4 py-3 text-sm text-ui-warning">
          {lang === 'ar'
            ? 'سجل المشتريات التاريخي مقيد حسب صلاحية العرض. المستحق الظاهر لكل فاتورة صحيح للفاتورة المعروضة، أما إجماليات الفترات القديمة فتشمل فقط الفواتير المسموح لك برؤيتها.'
            : 'Historical purchases are visibility-limited. Outstanding shown per visible invoice is correct for that invoice; older-period totals include only invoices you are allowed to see.'}
        </div>
      )}

      {metaReady && !modalOpen && warehouses.length === 0 && !loading && (
        <PrerequisiteAlertBanner
          step={PREREQUISITE_STEPS.create_warehouse}
          actionLabel={lang === 'ar' ? 'إعداد مخزن للمشتريات' : 'Set up a warehouse for purchases'}
          onAction={can('warehouses.manage') && can('warehouses.view') ? () =>
            startGuidance(
              PREREQUISITE_STEPS.create_warehouse,
              'purchase_create',
              location.pathname,
              { form, lineItems },
              'تسجيل مشتريات',
              'Purchase Invoices'
            )
          : undefined}
        />
      )}

      {metaReady && !modalOpen && suppliers.length === 0 && !loading && (
        <PrerequisiteAlertBanner
          step={PREREQUISITE_STEPS.create_supplier}
          actionLabel={lang === 'ar' ? 'إعداد مورد للمشتريات' : 'Set up a supplier for purchases'}
          onAction={can('suppliers.manage') && can('suppliers.view') ? () =>
            startGuidance(
              PREREQUISITE_STEPS.create_supplier,
              'purchase_create',
              location.pathname,
              { form, lineItems },
              'تسجيل مشتريات',
              'Purchase Invoices'
            )
          : undefined}
        />
      )}

      <DesignListPanel testId="purchases-table-panel" busy={loading || loadingMore}
        className="ui-accent-purchase min-w-0 [&_thead_th]:border-y [&_thead_th]:border-ui-border-strong [&_thead_th]:bg-ui-page-alt"
        footer={<DesignPagination loaded={items.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />}>
        <ProcurementRegisterTools label={lang === 'ar' ? 'بحث وفلاتر المشتريات' : 'Purchase search and filters'}
          testId="purchases-search-panel"
          inlineClassName="mb-2 flex min-w-0 flex-col items-stretch gap-1.5 rounded-xl border border-ui-border-strong bg-ui-page-alt p-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
          <div className="min-w-0 flex-1 sm:min-w-56">
            <DesignSearch value={search} onChange={setSearch} onSubmitSearch={submitSearch}
              label={lang === 'ar' ? 'ابحث برقم الفاتورة أو المورد' : 'Search by invoice number or supplier'}
              placeholder={lang === 'ar' ? 'رقم الفاتورة أو المورد' : 'Invoice number or supplier'} testId="purchases-search" />
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm text-ui-text">
            <input type="checkbox" checked={showAuditRevisions} onChange={(event) => setShowAuditRevisions(event.target.checked)} className="h-4 w-4 shrink-0" />
            {lang === 'ar' ? 'نسخ الفواتير السابقة للمراجعة فقط' : 'Audit revisions only'}
          </label>
        </ProcurementRegisterTools>
        <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} error={error} emptyMessage={t('noData')} onRowClick={viewPurchase}
          columnTotals={!showAuditRevisions && branchScope.selectedBranchIds.length === 1 ? [
            { key: 'total', label: lang === 'ar' ? 'إجمالي المشتريات المعروضة' : 'Visible purchases total', value: (row) => Number(row.total), format: (sum) => formatFinancialCurrency(sum, currency, lang) },
            { key: 'supplier_outstanding', label: lang === 'ar' ? 'إجمالي المستحق للموردين' : 'Visible supplier outstanding', value: (row) => supplierOutstanding(row.total, row.paid_amount, row.returned_amount), format: (sum) => formatFinancialCurrency(sum, currency, lang) },
          ] : undefined} />
      </DesignListPanel>

      {editRead && !viewModal && <div data-testid="purchase-edit-read-status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-ui-muted">
        <p role={editRead.status === 'loading' ? 'status' : 'alert'}>{editRead.status === 'loading'
          ? (lang === 'ar' ? `جارٍ تحميل بنود الفاتورة ${editRead.invoice}…` : `Loading invoice ${editRead.invoice}…`)
          : (lang === 'ar' ? `تعذر تحميل بنود الفاتورة ${editRead.invoice}. أعد اختيار تعديل الفاتورة.` : `Could not load invoice ${editRead.invoice}. Select Edit invoice again.`)}</p>
        <Button variant="secondary" size="sm" onClick={retireEditRead}>{t('cancel')}</Button>
      </div>}

      {/* Add / Edit Purchase Modal */}
      <Modal
        open={modalOpen}
        onClose={() => { if (!purchaseSaveLock.current && !scanCreateLock.current) { setModalOpen(false); setEditingPurchase(null); } }}
        closeDisabled={purchaseSaving || scanCreating}
        title={editingPurchase ? (lang === 'ar' ? `تعديل فاتورة ${editingPurchase.invoice_number}` : `Edit ${editingPurchase.invoice_number}`) : t('purchaseInvoice')}
        size="xl"
      >
        <div className="space-y-4">
          {shortageScope && <p data-testid="purchase-shortage-draft" className="rounded-md border border-ui-warning/30 bg-ui-warning/10 p-3 text-sm text-ui-text">
            {lang === 'ar' ? 'مسودة من نقص الخامات في المخزن المحدد. الكميات حسب الرصيد وقت التحقق؛ اختر المورد وأدخل الأسعار يدويًا ثم احفظ الفاتورة بنفسك.' : 'Draft from raw shortages in the selected warehouse. Quantities reflect the balance at the check; choose a supplier, enter prices manually, then save yourself.'}
          </p>}
          {editingPurchase && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-200">
              {lang === 'ar'
                ? 'سيتم عكس النسخة الحالية وإعادة تسجيل النسخة المصححة داخل عملية واحدة آمنة، مع الاحتفاظ بالنسخة السابقة كمرتجع للمراجعة.'
                : 'The current version will be reversed and the corrected version posted atomically; the prior version remains as a returned audit revision.'}
            </div>
          )}
          <div className="grid grid-cols-2 gap-4">
            <Select disabled={!formMetaReady} label={t('supplier')} value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })} required>
              <option value="">--</option>
              {formSuppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Select disabled={!formMetaReady || !!shortageScope} label={t('warehouse')} value={form.warehouse_id} onChange={(e) => setForm({ ...form, warehouse_id: e.target.value })}>
              <option value="">--</option>
              {formWarehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            {branchScope.isAggregate && !editingPurchase ? <Select
              label={t('branch')}
              value={form.branch_id}
              onChange={(e) => {
                const nextBranchId = e.target.value;
                if (!branchScope.selectedBranchSet.has(nextBranchId) || hasSelectedLines || purchaseSaving || scanCreateLock.current) return;
                setForm(prev => ({ ...prev, branch_id: nextBranchId, supplier_id: '', warehouse_id: '' }));
              }}
              disabled={hasSelectedLines || purchaseSaving || scanCreating || !!shortageScope}
            >
              <option value="">--</option>
              {branches.filter(b => branchScope.selectedBranchSet.has(b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select> : <div className="text-sm" data-testid="purchase-active-branch">
              <span className="block text-ui-muted">{t('branch')}</span>
              <span className="font-semibold">{branches.find(b => b.id === form.branch_id)?.name || form.branch_id || '--'}</span>
            </div>}
            <Select label={t('paymentMethod')} value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value })}>
              <option value="cash">{t('cash')}</option>
              <option value="credit">{purchasePaymentLabel('credit', lang as 'ar' | 'en')}</option>
            </Select>
          </div>

          {!formMetaReady && <div role="status" className="flex flex-wrap gap-2 items-center text-sm text-ui-muted">
            {!metaBranch ? (lang === 'ar' ? 'أعد اختيار فرع الفاتورة من محدد الفروع؛ مسودتك محفوظة في هذه النافذة.' : 'Select the invoice branch in the shared scope; this draft is retained here.') :
              metaFailed === metaKey ? <>
                {lang === 'ar' ? 'تعذر تحميل بيانات فرع الفاتورة.' : 'Could not load invoice branch data.'}
                <Button size="sm" variant="outline" onClick={() => void loadMeta()}>{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}</Button>
              </> : (lang === 'ar' ? 'جارٍ تحميل بيانات فرع الفاتورة…' : 'Loading invoice branch data…')}
          </div>}
          <fieldset disabled={!formMetaReady || purchaseSaving || scanCreating} className="min-w-0">
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-semibold text-ui-muted">{t('addProduct')}</h3>
              <Button size="sm" variant="outline" onClick={addLine}><Plus className="w-4 h-4" /> {t('add')}</Button>
            </div>
            {!editingPurchase && branchScope.isAggregate && hasSelectedLines && <p className="mb-2 text-xs text-ui-muted">
              {lang === 'ar' ? 'لتغيير فرع الفاتورة، احذف البنود المختارة أولًا.' : 'To change the invoice branch, remove the selected items first.'}
            </p>}
            {!editingPurchase && formMetaReady && can('purchases.manage') && !purchaseSaving && !unresolvedPurchase && !pendingCreate && !purchaseStorageUnavailable && <PurchaseInvoiceImageDraft
              key={metaKey!}
              lang={lang}
              catalog={[
                ...products.map(item => ({ key: 'product:' + item.id, type: 'product' as const, id: item.id, name: item.name, code:item.sku, barcode:item.barcode, units: [] })),
                ...formRawMaterials.map(item => ({ key: 'raw:' + item.id, type: 'raw' as const, id: item.id, name: item.name,code:item.code,
                  units: purchaseUnitOptions(item.id).map(option => option.value) })),
              ]}
              onAppendMany={appendScannedBatch}
              canCreateProduct={can('products.create')} canCreateRaw={can('raw_materials.manage')}
              rawUnits={rawUnits} onCreate={createScannedCatalogItem}
            />}
            <PurchaseRawQuickPicker
              materials={formRawMaterials}
              selectedIds={selectedRawIds}
              onAdd={selectRawMaterial}
              onStartQuantities={() => focusRawQuantity(rawQuantityInputs()[0])}
              lang={lang}
            />
            <div className="space-y-2" ref={lineGrid}>
              {lineItems.map((l, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 items-center">
                  <select aria-label={`${lang === 'ar' ? 'نوع البند' : 'Line type'} ${i + 1}`} value={l.line_type} onChange={(e) => updateLine(i, 'line_type', e.target.value)} className="col-span-2 rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm">
                    <option value="product">{t('product')}</option>
                    <option value="raw">{t('rawMaterial')}</option>
                  </select>
                  <div className="col-span-3">
                    {l.line_type === 'product' ? (
                      <select aria-label={`${t('product')} ${i + 1}`} value={l.product_id} onChange={(e) => updateLine(i, 'product_id', e.target.value)} className="w-full rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm">
                        <option value="">--</option>
                        {formMetaReady && products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    ) : (
                      <div className="flex gap-1">
                        <select aria-label={`${t('rawMaterial')} ${i + 1}`} value={l.raw_material_id} onChange={(e) => selectRawMaterial(e.target.value, i)} className="min-w-0 flex-1 rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm">
                          <option value="">--</option>
                          {formRawMaterials.map((rm) => <option key={rm.id} value={rm.id}>{rm.name} · {rm.unit?.symbol || rm.unit?.name || (lang === 'ar' ? 'وحدة غير محددة' : 'Unit not set')}</option>)}
                        </select>
                        {can('raw_materials.manage') && (
                          <button
                            type="button"
                            title={lang === 'ar' ? 'إنشاء خامة جديدة' : 'Create raw material'}
                            onClick={() => openInlineRaw(i)}
                            className="shrink-0 rounded-md border border-ui-border px-2 text-ui-info hover:bg-ui-info-soft"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {l.line_type === 'raw' ? (
                    <select
                      value={l.unit_name}
                      onChange={(e) => changePurchaseUnit(i, e.target.value)}
                      className="col-span-2 rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm"
                      title={`${lang === 'ar' ? 'وحدة الشراء' : 'Purchase unit'} · ${lang === 'ar' ? 'وحدة التخزين' : 'Stock unit'}: ${rawUnitName(l.raw_material_id)}`}
                    >
                      {purchaseUnitOptions(l.raw_material_id).map((unit) => <option key={unit.value} value={unit.value}>{unit.label}</option>)}
                    </select>
                  ) : (
                    <input value={l.unit_name} onChange={(e) => updateLine(i, 'unit_name', e.target.value)} className="col-span-2 rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm" placeholder={lang === 'ar' ? 'الوحدة' : 'Unit'} />
                  )}
                  <input type="number" placeholder={t('quantity')} aria-label={`${t('quantity')} ${i + 1}`} step="any" min="0" data-purchase-raw-quantity={l.line_type === 'raw' && l.raw_material_id ? '' : undefined} onKeyDown={l.line_type === 'raw' && l.raw_material_id ? moveRawQuantity : undefined} value={l.quantity || ''} onChange={(e) => updateLine(i, 'quantity', parseFloat(e.target.value) || 0)} className="col-span-1 rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm" />
                  <input type="number" placeholder={t('cost')} aria-label={`${t('cost')} ${i + 1}`} step="any" min="0" value={l.line_type === 'raw' && l.raw_material_id && !l.priceStatus ? l.unit_cost : l.unit_cost || ''} onChange={(e) => {
                    if (l.line_type === 'raw' && l.raw_material_id && !e.target.value) {
                      setLineItems((current) => current.map((line, index) => index === i ? { ...line, unit_cost: 0, priceTicket: undefined, priceStatus: 'manual' } : line));
                    } else updateLine(i, 'unit_cost', parseFloat(e.target.value) || 0);
                  }} className="col-span-2 rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm" />
                  <span className="col-span-1 text-sm text-ui-muted text-end">{formatCurrency(l.quantity * l.unit_cost, formCurrency, lang)}</span>
                  <button type="button" aria-label={`${lang === 'ar' ? 'حذف البند' : 'Remove line'} ${i + 1}`} onClick={() => removeLine(i)} className="col-span-1 p-1.5 text-ui-danger hover:bg-ui-danger-soft rounded-md"><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
          </fieldset>

          {lineItems.some((line) => line.priceStatus) && <p role="status" className="text-xs text-ui-muted">
            {lang === 'ar' ? 'يمكنك تعديل سعر الفاتورة. لو السعر المعتمد غير متاح، أدخل السعر يدويًا.' : 'Invoice prices are editable. Enter a price manually if the approved price is unavailable.'}
          </p>}
          <p className="text-xs text-ui-muted" data-testid="purchase-unit-conversion-hint">
            {lang === 'ar'
              ? 'عند تغيير وحدة شراء الخامة (كيلو/جرام أو لتر/مل)، يتم تعديل الكمية وسعر الوحدة معًا مع الحفاظ على قيمة البند. الوحدات غير المتوافقة لا تتحول تلقائيًا.'
              : 'Changing raw-material purchase units (kg/g or L/mL) adjusts quantity and unit price together while preserving the line total. Incompatible units are not converted automatically.'}
          </p>
          {purchaseRecovery}
          {purchaseStorageUnavailable && <p role="alert">{storageError}</p>}
          {unresolvedPurchase && <p role="alert" className="text-sm text-ui-text">
            {lang === 'ar' ? `حفظ ${unresolvedPurchase} غير مؤكد. راجع سجل المشتريات قبل التكرار.` : `Saving ${unresolvedPurchase} is unconfirmed. Check the purchase register before retrying.`}
          </p>}
          <div className="flex justify-between items-center pt-2 border-t border-ui-border">
            <span className="text-lg font-bold">{t('total')}: {formatCurrency(subtotal, formCurrency, lang)}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={purchaseSaving || scanCreating} onClick={() => { setModalOpen(false); setEditingPurchase(null); }}>{t('cancel')}</Button>
              <Button keepAccessibleLabel busy={purchaseSaving} busyLabel={lang === 'ar' ? 'جارٍ الحفظ…' : 'Saving…'} disabled={!formMetaReady || purchaseSaving || scanCreating || !!unresolvedPurchase || !!pendingCreate || purchaseStorageUnavailable || !recoveryKey} onClick={save}>{editingPurchase ? (lang === 'ar' ? 'حفظ التعديل' : 'Save changes') : t('save')}</Button>
            </div>
          </div>
        </div>
      </Modal>

      <Modal open={rawModalOpen} onClose={() => setRawModalOpen(false)} title={lang === 'ar' ? 'إضافة خامة أثناء الفاتورة' : 'Add raw material'} size="sm">
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-ui-muted">{lang === 'ar' ? 'كود الخامة' : 'Raw code'}</label>
            <input value={rawForm.code} onChange={(e) => setRawForm({ ...rawForm, code: e.target.value })} className="w-full rounded-md border border-ui-border bg-ui-surface px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-ui-muted">{lang === 'ar' ? 'اسم الخامة' : 'Raw-material name'}</label>
            <input value={rawForm.name} onChange={(e) => setRawForm({ ...rawForm, name: e.target.value })} className="w-full rounded-md border border-ui-border bg-ui-surface px-3 py-2 text-sm" />
          </div>
          <Select label={lang === 'ar' ? 'وحدة القياس' : 'Measurement unit'} value={rawForm.unit_id} onChange={(e) => setRawForm({ ...rawForm, unit_id: e.target.value })} required>
            <option value="">--</option>
            {rawUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.symbol ? ` (${unit.symbol})` : ''}</option>)}
          </Select>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRawModalOpen(false)}>{t('cancel')}</Button>
            <Button onClick={saveInlineRaw}>{t('save')}</Button>
          </div>
        </div>
      </Modal>

      {/* View Purchase Modal */}
      <Modal open={!!viewModal} onClose={closePurchaseView} title={t('purchaseInvoice')} size="lg">
        {editRead && <p role={editRead.status === 'loading' ? 'status' : 'alert'} className="mb-2 text-sm text-ui-muted">{editRead.status === 'loading'
          ? (lang === 'ar' ? `جارٍ تحميل بنود الفاتورة ${editRead.invoice}…` : `Loading invoice ${editRead.invoice}…`)
          : (lang === 'ar' ? 'تعذر تحميل بنود الفاتورة. أعد اختيار تعديل الفاتورة.' : 'Could not load invoice. Select Edit invoice again.')}</p>}
        {viewModal && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-ui-subtle">{t('invoice')}: </span><span className="font-medium">{viewModal.invoice_number}</span></div>
              <div><span className="text-ui-subtle">{t('date')}: </span><span className="font-medium">{formatDate(viewModal.created_at, lang)}</span></div>
              <div><span className="text-ui-subtle">{t('supplier')}: </span><span className="font-medium">{(viewModal as Purchase & { supplier?: Supplier }).supplier?.name || '-'}</span></div>
              <div><span className="text-ui-subtle">{t('paymentMethod')}: </span><span className="font-medium">{purchasePaymentLabel(viewModal.payment_method, lang as 'ar' | 'en')}</span></div>
              <div><span className="text-ui-subtle">{lang === 'ar' ? 'مستحق للمورد' : 'Supplier outstanding'}: </span><span className="font-semibold">{formatCurrency(supplierOutstanding(viewModal.total, viewModal.paid_amount, viewModal.returned_amount), currency, lang)}</span></div>
              <div><span className="text-ui-subtle">{t('status')}: </span><span className={`font-semibold ${viewModal.status === 'returned' ? 'text-amber-700 dark:text-amber-300' : ''}`}>{purchaseStatusLabel(viewModal.status)}</span></div>
            </div>
            <div className="border-t border-ui-border pt-3">
              {purchaseViewStatus !== 'ready' && <p role={purchaseViewStatus === 'error' ? 'alert' : 'status'}>
                {purchaseViewStatus === 'error'
                  ? (lang === 'ar' ? 'تعذر تحميل بنود الفاتورة.' : 'Invoice items could not be loaded.')
                  : (lang === 'ar' ? 'جاري تحميل بنود الفاتورة…' : 'Loading invoice items…')}
              </p>}
              <table className="w-full text-sm">
                <thead><tr className="border-b border-ui-border">
                  <th className="text-start py-2 font-semibold text-ui-muted">{t('productName')}</th>
                  <th className="text-center py-2 font-semibold text-ui-muted">{t('quantity')}</th>
                  <th className="text-center py-2 font-semibold text-ui-muted">{t('cost')}</th>
                  <th className="text-end py-2 font-semibold text-ui-muted">{t('total')}</th>
                </tr></thead>
                <tbody>
                  {viewItems.map((i, idx) => (
                    <tr key={idx} className="border-b border-ui-border">
                      <td className="py-2 text-ui-text">{i.name}</td>
                      <td className="py-2 text-center text-ui-text">{i.quantity} {i.unit_name}</td>
                      <td className="py-2 text-center text-ui-text">{formatCurrency(i.unit_cost, currency, lang)}</td>
                      <td className="py-2 text-end font-medium text-ui-text">{formatCurrency(i.total, currency, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between text-lg font-bold pt-2 border-t border-ui-border">
              <span>{t('total')}</span>
              <span className="text-brand-600 dark:text-brand-400">{formatCurrency(viewModal.total, currency, lang)}</span>
            </div>
            {viewModal.status === 'completed' && can('purchases.manage') && (
              <div className="flex justify-end">
                <Button variant="outline" onClick={() => void openEdit(viewModal)}><Edit2 className="h-4 w-4" /> {lang === 'ar' ? 'تعديل الفاتورة' : 'Edit invoice'}</Button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </DesignSurface>
  );
}
