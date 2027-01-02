import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { StatCard } from '@/components/PageHeader';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { RecordFocus, useRecordFocus } from '@/components/RecordFocus';
import type { CreateProductInput } from '@/api/domains/catalog';
import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Edit2, Trash2, Download, Upload, Barcode as BarcodeIcon, QrCode, Move, SlidersHorizontal, Package, CheckCircle2, Layers, Tag, LayoutGrid, List, Eye } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader } from '@/components/design/DesignSurface';
import { DesignSearch } from '@/components/design/DesignSearch';
import { DesignListPanel } from '@/components/design/DesignListPanel';
import { needsListViewport } from '@/components/design/designListViewport';
import { DesignPagination } from '@/components/design/DesignPagination';
import { WorkspaceMeter } from '@/components/design/WorkspaceIndicators';
import { DataTable, type Column } from '@/components/DataTable';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Input, Select, Textarea } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { BranchBadge } from '@/components/BranchBadge';
import { formatCurrency, formatFinancialCurrency, formatNumber } from '@/lib/format';
import { exportToExcel, importFromExcel } from '@/lib/excel';
import { logAudit } from '@/lib/audit';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import { useServerListSearch } from '@/hooks/useServerListSearch';
import { invalidatePosCatalogCache } from '@/core/offline/invalidatePosCatalogCache';
import { CatalogImageImportDialog } from '@/features/catalog/components/CatalogImageImportDialog';
import { ManualProductBatchDialog } from '@/features/catalog/components/ManualProductBatchDialog';
import { BarcodeProductImportDialog } from '@/features/catalog/components/BarcodeProductImportDialog';
import { ProductImage } from '@/features/catalog/components/ProductImage';
import { ProductImageAdjustModal, type ProductImageView } from '@/features/catalog/components/ProductImageAdjustModal';
import { BusinessAttributesFields } from '@/features/shared/BusinessAttributesFields';
import type { Product, Category, ProductUnit, ProductComponentInput } from '@/lib/types';
import { APP_ROUTES } from '@/core/navigation/routes';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';

import { includePendingComponent, positiveRecipeYield, validComponentRows } from '@/features/catalog/productCompositionDraft';

const detailPath = (productId: string) => `${APP_ROUTES.products}/${encodeURIComponent(productId)}`;

const UNIT_NAMES = ['piece', 'carton', 'box', 'pack', 'kg', 'liter', 'meter', 'gram'];

function productUnitsPayload(units: ProductUnit[]) {
  return units.filter(unit => unit.unit_name).map(unit => ({
    unit_name: unit.unit_name, unit_name_en: unit.unit_name_en || unit.unit_name,
    conversion_factor: unit.conversion_factor, sale_price: unit.sale_price, cost_price: unit.cost_price,
    barcode: unit.barcode || null, is_base: unit.is_base,
  }));
}

function componentSignature<T>(rows: T[], key: (row: T) => string, values: (row: T) => number[]) {
  return JSON.stringify(rows.map(row => [key(row), ...values(row)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

const rawSignature = (rows: OperationalIngredient[]) => componentSignature(
  rows, row => row.raw_material_id, row => [row.quantity, row.wastage_percent],
);
const groupSignature = (rows: {unit_id: string; quantity: number}[]) => componentSignature(
  rows, row => row.unit_id, row => [row.quantity],
);
const legacySignature = (rows: ProductComponentInput[]) => componentSignature(
  rows, row => row.component_product_id, row => [row.quantity],
);

function parseBusinessAttributes(value: unknown, allowedKeys: ReadonlySet<string>): Record<string, unknown> {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

  return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([key, entry]) =>
    allowedKeys.has(key) && (entry == null || ['string', 'number', 'boolean'].includes(typeof entry)),
  ));
}

type OperationalIngredient = { raw_material_id: string; quantity: number; wastage_percent: number; raw_material?: { name: string } | null };
type RawMaterialOption = { id: string; name: string; branch_id: string | null };
type LinkedInventoryUnit = { unit_id: string; quantity: number; unit?: { id: string; name: string; unit_type: 'ready' | 'manufactured'; cost_price: number } | null };
type ManufacturedInventoryUnit = { id: string; name: string; unit_type: 'manufactured'; cost_price: number; branch_id: string | null };
type LinkedUnitLiveCost = { unit_id: string; unit_name: string; quantity: number; unit_cost: number; line_cost: number };
type ExpandedUnitRawMaterial = {
  root_unit_id: string;
  unit_id: string;
  unit_name: string;
  depth: number;
  raw_material_id: string;
  raw_material_name: string;
  effective_quantity: number;
  raw_unit_cost: number;
  line_cost: number;
};

export function ProductsPage() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const { show } = useToast();
  const can = useCan();
  const record = useRecordFocus();
  const branchFilter = useBranchFilter();
  const { runtime, canAccessPath } = useOrganizationModules();
  const supportsRawComposition = runtime.capabilities.has('raw_materials') || runtime.capabilities.has('recipes');
  const supportsComponentGroups = runtime.capabilities.has('component_groups');
  const supportsComposition = supportsRawComposition || supportsComponentGroups;
  const itemLabel = runtime.terminology.item[lang === 'ar' ? 'ar' : 'en'];
  const productBusinessFieldKeys = useMemo(
    () => new Set(runtime.runtimeFields.filter((field) => field.entity === 'product').map((field) => field.key)),
    [runtime.runtimeFields],
  );
  const { search, setSearch, searchTerm, submitSearch, clearSearch } = useServerListSearch();
  const [showInactive, setShowInactive] = useState(false);
  const { rows: products, loading, total, hasMore, loadMore, loadingMore, error: productListError, refresh: reloadProducts, fetchAll: fetchAllProducts } = usePaginatedRows<Product>({
    table: 'products',
    filters: record.id ? [{ column: 'id', value: record.id }]
      : showInactive ? undefined : [{ column: 'is_active', value: true }],
    select: '*',
    order: { column: 'created_at', ascending: false },
    branch_id: branchFilter,
    enabled: can('products.view') && (!record.id || Boolean(branchFilter)),
    search: { term: record.id ? '' : searchTerm, columns: ['name', 'name_en', 'barcode', 'sku'] },
    pageSize: 20,
    strictPageSize: true,
  });
  const [categorySnapshot, setCategorySnapshot] = useState<{ branch: string | null; rows: Category[] } | null>(null);
  // Never offer categories from a previous branch while a new query is pending.
  const categories = categorySnapshot?.branch === branchFilter ? categorySnapshot.rows : [];
  const [modalOpen, setModalOpen] = useState(false);
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [ingredientsModalOpen, setIngredientsModalOpen] = useState(false);
  const [editSection, setEditSection] = useState<'basic' | 'components' | 'units'>('basic');
  const [catalogToolsOpen, setCatalogToolsOpen] = useState(false);
  const [manualBatchIntent,setManualBatchIntent]=useState<{branchId:string;actorId:string}|null>(null);
  const manualBatchBranch=manualBatchIntent&&manualBatchIntent.actorId===user?.id&&manualBatchIntent.branchId===branchFilter ? manualBatchIntent.branchId : null;
  const manualBatchScope=useRef({actorId:user?.id||'',branchId:branchFilter});
  manualBatchScope.current={actorId:user?.id||'',branchId:branchFilter};
  useEffect(()=>{if(manualBatchIntent && !manualBatchBranch)setManualBatchIntent(null);},[manualBatchIntent,manualBatchBranch]);
  const [barcodeImportBranch, setBarcodeImportBranch] = useState<string | null>(null);
  const [imageImportBranch,setImageImportBranch]=useState<string|null>(null);
  const imageImportScope=useRef({branchId:branchFilter,allowed:false});
  imageImportScope.current={branchId:branchFilter,allowed:can('products.view')&&can('products.import')&&can('products.create')};

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('list');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [composedOnly, setComposedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'newest' | 'name' | 'price-desc' | 'price-asc'>('newest');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = useState<Product | null>(null);
  const linkedDetailEdit = useRef<{ id: string; branchId: string } | null>(null);
  const activeBranchRef = useRef(branchFilter);
  activeBranchRef.current = branchFilter;
  const editorMounted = useRef(false);
  useEffect(() => { editorMounted.current = true; return () => { editorMounted.current = false; }; }, []);
  const returnToLinkedDetail = () => {
    const target = linkedDetailEdit.current;
    linkedDetailEdit.current = null;
    if (editorMounted.current && target && target.id === editing?.id && target.branchId === activeBranchRef.current) {
      navigate(detailPath(target.id), { replace: true });
    }
  };
  const closeProductEditor = () => {
    if (saveLock.current) return;
    setQuickModalOpen(false);
    setModalOpen(false);
    setIngredientsModalOpen(false);
    returnToLinkedDetail();
  };
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [codePreview, setCodePreview] = useState<{ kind: 'barcode' | 'qr'; product: Product } | null>(null);
  const [codeStatus, setCodeStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [imageAdjustOpen, setImageAdjustOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const barcodeCanvasRef = useRef<HTMLCanvasElement>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  useEffect(() => {
    if (!codePreview) return;
    let active = true;
    const { kind, product } = codePreview;
    void import('@/lib/barcode').then(async ({ renderBarcode, generateQRCodeDataURL }) => {
      if (!active) return;
      if (kind === 'barcode') {
        const canvas = barcodeCanvasRef.current;
        if (!canvas) throw new Error('MISSING_BARCODE_CANVAS');
        renderBarcode(canvas, product.barcode || product.id);
      } else {
        const url = await generateQRCodeDataURL(JSON.stringify({
          id: product.id, name: product.name, barcode: product.barcode, price: product.sale_price,
        }));
        if (!active) return;
        setQrDataUrl(url);
      }
      setCodeStatus('ready');
    }).catch(() => { if (active) setCodeStatus('error'); });
    return () => { active = false; };
  }, [codePreview]);

  const { effectiveSettings } = useSettings();
  const { branches, loading: branchesLoading } = useBranches();
  const currency = effectiveSettings(branchFilter)?.currency || 'EGP';
  const branchLabel = (id: string | null | undefined) => branches.find((b) => b.id === id)?.name || '';
  const productCategoryName = (product: Product) => categories.find((item) => item.id === product.category_id)?.name || product.category?.name || '';
  const productSpecSummary = (product: Product) => {
    if (runtime.key !== 'carton_manufacturing') return '';
    const attributes = product.business_attributes || {};
    const dimensions = [attributes.inner_length_mm, attributes.inner_width_mm, attributes.inner_height_mm]
      .map((value) => typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '')
      .filter(Boolean);
    return [
      attributes.customer_spec_code,
      dimensions.length === 3 ? `${dimensions.join(' × ')} ${lang === 'ar' ? 'مم' : 'mm'}` : '',
      attributes.board_grade,
      attributes.flute_profile,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join(' · ');
  };

  const [form, setForm] = useState({
    name: '', name_en: '', barcode: '', sku: '', category_id: '', description: '',
    cost_price: 0, sale_price: 0, wholesale_price: 0, image_url: '', image_position_x: 0, image_position_y: 0, image_zoom: 1, is_active: true, low_stock_threshold: 5, min_stock: 0, max_stock: 0, reorder_point: 0, product_type: 'ready' as 'ready' | 'manufactured',
    branch_id: '',
  });
  const [businessAttributes, setBusinessAttributes] = useState<Record<string, unknown>>({});
  const [units, setUnits] = useState<ProductUnit[]>([]);
  const [productComponents, setProductComponents] = useState<ProductComponentInput[]>([]);
  const [stockComponents, setStockComponents] = useState<{ product_id: string; name: string; total: number; cost_price: number }[]>([]);
  const [componentSel, setComponentSel] = useState('');
  const [componentQty, setComponentQty] = useState(1);
  const [recipeIngredients, setRecipeIngredients] = useState<OperationalIngredient[]>([]);
  const [recipeYield, setRecipeYield] = useState(1);
  const [rawMaterialOptions, setRawMaterialOptions] = useState<RawMaterialOption[]>([]);
  const [rawMaterialSel, setRawMaterialSel] = useState('');
  const [rawMaterialQty, setRawMaterialQty] = useState(1);
  const [rawMaterialWaste, setRawMaterialWaste] = useState(0);
  const [linkedInventoryUnits, setLinkedInventoryUnits] = useState<LinkedInventoryUnit[]>([]);
  const [manufacturedInventoryUnits, setManufacturedInventoryUnits] = useState<ManufacturedInventoryUnit[]>([]);
  const [linkedUnitSel, setLinkedUnitSel] = useState('');
  const [linkedUnitQty, setLinkedUnitQty] = useState(1);
  const [liveProductCosts, setLiveProductCosts] = useState<Record<string, number>>({});
  const [liveCompositionCost, setLiveCompositionCost] = useState<number | null>(null);
  const [linkedUnitLiveCosts, setLinkedUnitLiveCosts] = useState<Record<string, LinkedUnitLiveCost>>({});
  const [expandedUnitRawMaterials, setExpandedUnitRawMaterials] = useState<ExpandedUnitRawMaterial[]>([]);

  const loadLiveProductCosts = useCallback(async () => {
    try {
      const { data, error } = await api.catalog.getProductLiveCosts({ p_branch_id: branchFilter || null });
      if (error) throw error;
      const next: Record<string, number> = {};
      for (const row of data || []) next[row.product_id] = Number(row.calculated_cost) || 0;
      setLiveProductCosts(next);
    } catch {
      // Keep the stored product cost as a safe display fallback.
      setLiveProductCosts({});
    }
  }, [branchFilter]);

  const loadStockComponents = useCallback(async () => {
    if (!supportsComposition) {
      setStockComponents([]);
      return;
    }
    let invQuery = supabase.from('inventory').select('product_id, quantity, product:products(id, name, cost_price, is_active)');
    if (branchFilter) {
      const { data: whs } = await supabase.from('warehouses').select('id').eq('branch_id', branchFilter).eq('is_active', true);
      const ids = ((whs as { id: string }[] | null) || []).map((w) => w.id);
      if (ids.length === 0) { setStockComponents([]); return; }
      invQuery = invQuery.in('warehouse_id', ids);
    }
    const { data } = await invQuery;
    const totals: Record<string, { name: string; cost_price: number; total: number }> = {};
    for (const row of ((data || []) as unknown as { product_id: string; quantity: number; product: { id: string; name: string; cost_price: number; is_active: boolean } | null }[])) {
      if (!row.product || !row.product.is_active) continue;
      const t = totals[row.product_id] || { name: row.product.name, cost_price: row.product.cost_price, total: 0 };
      t.total += Number(row.quantity) || 0;
      totals[row.product_id] = t;
    }
    setStockComponents(Object.entries(totals).filter(([, v]) => v.total > 0).map(([product_id, v]) => ({ product_id, name: v.name, total: v.total, cost_price: v.cost_price })).sort((a, b) => a.name.localeCompare(b.name)));
  }, [branchFilter, supportsComposition]);

  useEffect(() => {
    let current = true;
    let cq = supabase.from('categories').select('*');
    if (branchFilter) cq = cq.eq('branch_id', branchFilter);
    void (async () => {
      try {
        const { data, error } = await cq.order('name');
        if (!current) return;
        if (error) throw error;
        setCategorySnapshot({ branch: branchFilter, rows: (data as Category[]) || [] });
      } catch {
        if (!current) return;
        // Categories are optional, but the operator must know the directory failed.
        setCategorySnapshot({ branch: branchFilter, rows: [] });
        show(lang === 'ar' ? 'تعذّر تحميل التصنيفات. راجع الاتصال قبل اختيار تصنيف.' : 'Could not load categories. Check your connection before selecting a category.', 'error');
      }
    })();
    return () => { current = false; };
    // Only a branch change should launch a fresh directory request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchFilter]);
  useEffect(() => { loadLiveProductCosts(); }, [loadLiveProductCosts]);

  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const quickEditorRef = useRef<HTMLDivElement>(null);
  const focusNextBarcode = useRef(false);
  useEffect(() => {
    if (!quickModalOpen || saving || !focusNextBarcode.current) return;
    focusNextBarcode.current = false;
    quickEditorRef.current?.querySelector<HTMLInputElement>('[data-testid="quick-product-barcode"]')?.focus();
  }, [quickModalOpen, saving]);
  const openingProduct = useRef(false);
  const initialRecipeVersion = useRef<number | null>(null);
  const initialRawSignature = useRef(rawSignature([]));
  const initialLinks = useRef<{ unit_id: string; quantity: number }[]>([]);
  const initialLegacy = useRef<ProductComponentInput[]>([]);
  const initialUnitPayload = useRef('[]');
  const canManageRecipes = can('recipes.manage');

  useEffect(() => {
    if (!(quickModalOpen || modalOpen || ingredientsModalOpen) || editing || !supportsRawComposition || !canManageRecipes || !form.branch_id) return;
    let active = true;
    setRawMaterialOptions([]);
    supabase.from('raw_materials').select('id,name,branch_id')
      .eq('branch_id', form.branch_id).eq('is_active', true).not('unit_id', 'is', null).order('name')
      .then(({ data, error }) => {
        if (!active) return;
        if (error) show(error.message, 'error');
        else setRawMaterialOptions(data ?? []);
      });
    return () => { active = false; };
  }, [quickModalOpen, modalOpen, ingredientsModalOpen, editing, supportsRawComposition, canManageRecipes, form.branch_id, show]);

  useEffect(() => {
    if (!(quickModalOpen || modalOpen || ingredientsModalOpen) || editing || !supportsComponentGroups || !form.branch_id) return;
    let active = true;
    setManufacturedInventoryUnits([]);
    supabase.from('inventory_units').select('id,name,unit_type,cost_price,branch_id')
      .eq('branch_id', form.branch_id).eq('unit_type', 'manufactured').eq('is_active', true).order('name')
      .then(({ data, error }) => {
        if (!active) return;
        if (error) show(error.message, 'error');
        else setManufacturedInventoryUnits((data || []) as ManufacturedInventoryUnit[]);
      });
    return () => { active = false; };
  }, [quickModalOpen, modalOpen, ingredientsModalOpen, editing, supportsComponentGroups, form.branch_id, show]);

  const filtered = products;
  const availableToAdd = stockComponents.filter((s) => s.product_id !== editing?.id && !productComponents.some((c) => c.component_product_id === s.product_id));
  const availableManufacturedToAdd = manufacturedInventoryUnits.filter((unit) => unit.branch_id === form.branch_id && !linkedInventoryUnits.some((row) => row.unit_id === unit.id));
  const availableRawMaterialsToAdd = rawMaterialOptions.filter((material) => !recipeIngredients.some((row) => row.raw_material_id === material.id));

  const resetNewProduct = (branchId: string, keepBranchOptions = false) => {
    setEditing(null);
    initialRecipeVersion.current = null;
    initialLinks.current = [];
    initialLegacy.current = [];
    initialUnitPayload.current = '[]';
    if (!keepBranchOptions) setRawMaterialOptions([]);
    setRawMaterialWaste(0);
    setComponentSel('');
    setComponentQty(1);
    if (!keepBranchOptions) setManufacturedInventoryUnits([]);
    setLinkedUnitSel('');
    setLinkedUnitQty(1);
    setEditSection('basic');
    setBusinessAttributes({});
    setProductComponents([]);
    setRecipeIngredients([]);
    setRecipeYield(1);
    setRawMaterialSel('');
    setRawMaterialQty(1);
    setLinkedInventoryUnits([]);
    setUnits([]);
    setForm({
      name:'',name_en:'',barcode:'',sku:'',category_id:'',description:'',
      cost_price:0,sale_price:0,wholesale_price:0,image_url:'',
      image_position_x:0,image_position_y:0,image_zoom:1,is_active:true,
      low_stock_threshold:5,min_stock:0,max_stock:0,reorder_point:0,
      product_type:'ready',branch_id:branchId,
    });
  };

  const openAdd = () => {
    if (!can('products.create') || openingProduct.current || saveLock.current) return;
    linkedDetailEdit.current = null;
    resetNewProduct(branchFilter || branches[0]?.id || '');
    focusNextBarcode.current = true;
    setQuickModalOpen(true);
  };

  const openEdit = async (p: Product, returnToDetail = false) => {
    if (openingProduct.current || saveLock.current) return;
    linkedDetailEdit.current = null;
    openingProduct.current = true;
    try {
    const stockComponentsPromise = supportsComposition ? loadStockComponents() : Promise.resolve();
    setEditing(p);
    setEditSection('basic');
    setBusinessAttributes(((p as Product & { business_attributes?: Record<string, unknown> }).business_attributes) || {});
    setForm({ name: p.name, name_en: p.name_en || '', barcode: p.barcode || '', sku: p.sku || '', category_id: p.category_id || '', description: p.description || '', cost_price: p.cost_price, sale_price: p.sale_price, wholesale_price: p.wholesale_price, image_url: p.image_url || '', image_position_x: Number(p.image_position_x) || 0, image_position_y: Number(p.image_position_y) || 0, image_zoom: Number(p.image_zoom) || 1, is_active: p.is_active, low_stock_threshold: p.low_stock_threshold, min_stock: p.min_stock ?? 0, max_stock: p.max_stock ?? 0, reorder_point: p.reorder_point ?? 0, product_type: p.product_type || 'ready', branch_id: p.branch_id || branchFilter || '' });
    const [u, comps] = await Promise.all([
      supabase.from('product_units').select('*').eq('product_id', p.id),
      supportsComposition
        ? supabase.from('product_components').select('component_product_id, quantity').eq('product_id', p.id)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (u.error || comps.error) { show((u.error || comps.error)?.message || t('error'), 'error'); return; }
    const loadedUnits = (u.data || []) as ProductUnit[];
    setUnits(loadedUnits);
    initialUnitPayload.current = JSON.stringify(productUnitsPayload(loadedUnits));
    initialLegacy.current = ((comps.data || []) as ProductComponentInput[]).map(c => ({ component_product_id: c.component_product_id, quantity: Number(c.quantity) })).sort((a,b) => a.component_product_id < b.component_product_id ? -1 : a.component_product_id > b.component_product_id ? 1 : 0);
    initialRecipeVersion.current = null;
    setProductComponents(((comps.data as { component_product_id: string; quantity: number }[] | null) || []).map((c) => ({ component_product_id: c.component_product_id, quantity: Number(c.quantity) || 1 })));
    const effectiveProductBranch = p.branch_id || branchFilter || '';
    setLiveCompositionCost(null);
    setLinkedUnitLiveCosts({});
    setExpandedUnitRawMaterials([]);
    if (supportsComposition && effectiveProductBranch) {
      try {
        const { data: compositionDetail, error: compositionDetailError } = await api.catalog.getProductOperationalComposition({
          p_product_id: p.id,
          p_branch_id: effectiveProductBranch,
        });
        if (compositionDetailError) throw compositionDetailError;
        if (compositionDetail?.success !== false) {
          setLiveCompositionCost(Number(compositionDetail?.calculated_cost) || 0);
          const unitCostMap: Record<string, LinkedUnitLiveCost> = {};
          for (const row of compositionDetail?.linked_units || []) {
            unitCostMap[row.unit_id] = {
              unit_id: row.unit_id,
              unit_name: row.unit_name,
              quantity: Number(row.quantity) || 0,
              unit_cost: Number(row.unit_cost) || 0,
              line_cost: Number(row.line_cost) || 0,
            };
          }
          setLinkedUnitLiveCosts(unitCostMap);
          setExpandedUnitRawMaterials((compositionDetail?.expanded_unit_raw_materials || []).map((row) => ({
            ...row,
            depth: Number(row.depth) || 0,
            effective_quantity: Number(row.effective_quantity) || 0,
            raw_unit_cost: Number(row.raw_unit_cost) || 0,
            line_cost: Number(row.line_cost) || 0,
          })));
        }
      } catch {
        // Editing still works if the live-cost helper is unavailable.
      }
    }
    let recipeRows: OperationalIngredient[] = [];
    let currentYield = 1;
    if (effectiveProductBranch && supportsRawComposition) {
      try {
        const [composition, rawResult] = await Promise.all([
          api.catalog.getProductDirectRawComponents(p.id, effectiveProductBranch),
          supabase.from('raw_materials').select('id,name,branch_id').eq('branch_id', effectiveProductBranch).eq('is_active', true).order('name'),
        ]);
        if (rawResult.error) throw rawResult.error;
        const options = ((rawResult.data || []) as RawMaterialOption[]);
        setRawMaterialOptions(options);
        const names = new Map(options.map((row) => [row.id, row.name]));
        currentYield = Number(composition.yield_quantity) || 1;
        initialRecipeVersion.current = composition.recipe_version ?? null;
        recipeRows = composition.items.map((row) => ({
          raw_material_id: row.raw_material_id,
          quantity: Number(row.quantity) || 0,
          wastage_percent: Number(row.wastage_percent) || 0,
          raw_material: { name: names.get(row.raw_material_id) || row.raw_material_id },
        }));
      } catch (compositionError) {
        show(compositionError instanceof Error ? compositionError.message : String(compositionError), 'error');
        setRawMaterialOptions([]);
        return;
      }
    } else {
      setRawMaterialOptions([]);
    }
    let displayInventoryLinks: LinkedInventoryUnit[] = [];
    if (supportsComponentGroups) {
      const { data: inventoryLinks, error: inventoryLinksError } = await supabase.from('product_unit_links').select('unit_id,quantity,unit:inventory_units(id,name,unit_type,cost_price)').eq('product_id', p.id);
      if (inventoryLinksError) { show(inventoryLinksError.message, 'error'); return; }
      displayInventoryLinks = ((inventoryLinks || []) as unknown as LinkedInventoryUnit[]).map((row) => ({ ...row, quantity: Number(row.quantity) || 0 }));
      if (effectiveProductBranch) {
        const { data: manufacturedUnits, error: manufacturedUnitsError } = await supabase.from('inventory_units').select('id,name,unit_type,cost_price,branch_id').eq('branch_id', effectiveProductBranch).eq('unit_type', 'manufactured').eq('is_active', true).order('name');
        if (manufacturedUnitsError) { show(manufacturedUnitsError.message, 'error'); return; }
        setManufacturedInventoryUnits(((manufacturedUnits || []) as unknown as ManufacturedInventoryUnit[]));
      } else {
        setManufacturedInventoryUnits([]);
      }
    } else {
      setManufacturedInventoryUnits([]);
    }
    await stockComponentsPromise;
    setRecipeYield(currentYield);
    initialRawSignature.current = rawSignature(recipeRows);
    setRecipeIngredients(recipeRows);
    setRawMaterialSel('');
    setRawMaterialQty(1);
    setRawMaterialWaste(0);
    initialLinks.current = displayInventoryLinks.map(({unit_id,quantity}) => ({unit_id,quantity})).sort((a,b) => a.unit_id < b.unit_id ? -1 : a.unit_id > b.unit_id ? 1 : 0);
    setLinkedInventoryUnits(displayInventoryLinks);
    setLinkedUnitSel('');
    setLinkedUnitQty(1);
    setComponentSel('');
    setComponentQty(1);
    if (returnToDetail && p.branch_id && p.branch_id === activeBranchRef.current) {
      linkedDetailEdit.current = { id: p.id, branchId: p.branch_id };
    }
    setQuickModalOpen(true);
    } catch (error) {
      show(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      openingProduct.current = false;
    }
  };

  const saveProduct = async (addAnother: boolean) => {
    if (editing ? !can('products.edit') : !can('products.create')) return;
    if (!form.name.trim()) { show(t('required') + ': ' + t('name'), 'error'); return; }
    const effectiveBranch = form.branch_id || branchFilter || '';
    if (!effectiveBranch) { show(lang === 'ar' ? 'اختر الفرع أولاً' : 'Select a branch first', 'error'); return; }
    if (editing && editing.branch_id && editing.branch_id !== effectiveBranch) { show(lang === 'ar' ? 'لا يمكن نقل المنتج بين الفروع من محرر المكونات.' : 'Cannot move a product between branches in the component editor.', 'error'); return; }
    let rawRows = recipeIngredients;
    let unitRows = linkedInventoryUnits;
    let legacyRows = productComponents;
    try {
      if (rawMaterialSel) {
        const material = rawMaterialOptions.find(row => row.id === rawMaterialSel && row.branch_id === effectiveBranch);
        if (!supportsRawComposition || !canManageRecipes || !material || !Number.isFinite(rawMaterialWaste) || rawMaterialWaste < 0) throw new Error('INVALID_DIRECT_RAW_COMPONENT');
        rawRows = includePendingComponent(rawRows, rawMaterialSel, rawMaterialQty, row => row.raw_material_id, (id, quantity) => ({ raw_material_id: id, quantity: quantity * positiveRecipeYield(recipeYield), wastage_percent: rawMaterialWaste, raw_material: { name: material.name } }));
      }
      if (componentSel) {
        if (!supportsComposition || componentSel === editing?.id || !availableToAdd.some(row => row.product_id === componentSel)) throw new Error('INVALID_LEGACY_COMPONENT');
        legacyRows = includePendingComponent(legacyRows, componentSel, componentQty, row => row.component_product_id, (id, quantity) => ({component_product_id:id,quantity}));
      }
      if (linkedUnitSel) {
        const unit = manufacturedInventoryUnits.find(row => row.id === linkedUnitSel && row.branch_id === effectiveBranch);
        if (!supportsComponentGroups || !unit) throw new Error('INVALID_MANUFACTURED_COMPONENT');
        unitRows = includePendingComponent(unitRows, linkedUnitSel, linkedUnitQty, row => row.unit_id, (id, quantity) => ({ unit_id: id, quantity, unit }));
      }
    } catch {
      show(lang === 'ar' ? 'تحقق من اختيار المكون والكمية والفرع قبل الحفظ.' : 'Check the selected component, quantity and branch before saving.', 'error');
      return;
    }
    // Metadata edits must not revalidate or rewrite unchanged legacy
    // compositions (which can refer to currently inactive catalog entries).
    const editRaw = !editing || rawSignature(rawRows) !== initialRawSignature.current;
    const editGroups = !editing || groupSignature(unitRows) !== groupSignature(initialLinks.current);
    const editLegacy = !editing || legacySignature(legacyRows) !== legacySignature(initialLegacy.current);
    const editComposition = editRaw || editGroups || editLegacy;
    if ((editRaw && (!validComponentRows(rawRows, row => row.raw_material_id) || rawRows.some(row => !Number.isFinite(row.wastage_percent) || row.wastage_percent < 0))) || (editGroups && !validComponentRows(unitRows, row => row.unit_id)) || (editLegacy && !validComponentRows(legacyRows, row => row.component_product_id))) { show(lang === 'ar' ? 'تحقق من كميات المكونات وعدم تكرارها.' : 'Check component quantities and duplicates.', 'error'); return; }
    const hasComponents = rawRows.length > 0 || unitRows.length > 0 || legacyRows.length > 0;
    const productType = hasComponents ? 'manufactured' as const : form.product_type;
    if (editComposition && supportsComposition && productType === 'manufactured' && !hasComponents) { show(t('manufacturedRequiresComponents'), 'error'); return; }
    if (editComposition && legacyRows.length > 0 && (rawRows.length > 0 || unitRows.length > 0)) {
      show(lang === 'ar' ? 'راجع مكونات المنتجات المخزنية القديمة قبل خلطها بالخامات والمصنّعات.' : 'Review legacy stock-product components before mixing them with raw materials and manufactured groups.', 'error'); return;
    }
    setRecipeIngredients(rawRows);
    setLinkedInventoryUnits(unitRows);
    setProductComponents(legacyRows);
    setComponentSel('');
    setRawMaterialSel('');
    setLinkedUnitSel('');
    setForm(current => ({ ...current, product_type: productType }));
    if (editGroups && supportsComponentGroups && unitRows.some((row) => row.quantity <= 0 || !manufacturedInventoryUnits.some((unit) => unit.id === row.unit_id && unit.branch_id === effectiveBranch))) { show(lang === 'ar' ? 'تحقق من مجموعات المكونات وكمياتها للفرع الحالي' : 'Check component groups and quantities for the current branch', 'error'); return; }
    if (editRaw && supportsRawComposition && canManageRecipes && rawRows.some((row) => row.quantity <= 0 || row.wastage_percent < 0 || !rawMaterialOptions.some((material) => material.id === row.raw_material_id && material.branch_id === effectiveBranch))) { show(lang === 'ar' ? 'تحقق من الخامات المباشرة وكمياتها للفرع الحالي' : 'Check direct raw materials and quantities for the current branch', 'error'); return; }
    if (!editing && supportsRawComposition && rawRows.length > 0 && !can('recipes.manage')) { show(lang === 'ar' ? 'لا تملك صلاحية إدارة الخامات المباشرة للمنتج.' : 'You do not have permission to manage direct product raw materials.', 'error'); return; }
    const payload = { ...form, barcode: form.barcode.trim() || null, sku: form.sku.trim() || null, product_type: productType, category_id: form.category_id || null, branch_id: effectiveBranch, business_attributes: businessAttributes };
    const unitPayload = productUnitsPayload(units);
    if (editing) {
      const { data, error } = await api.catalog.editProductOperational({
        p_product_id: editing.id, p_branch_id: effectiveBranch,
        p_expected_version: initialRecipeVersion.current, p_expected_links: initialLinks.current,
        // Do not revalidate or replace unchanged sales units during a barcode-only edit.
        p_product: payload, p_units: unitPayload.length > 0 && JSON.stringify(unitPayload) !== initialUnitPayload.current ? unitPayload : null,
        p_items: editRaw && supportsRawComposition && canManageRecipes ? rawRows.map(({raw_material_id,quantity,wastage_percent}) => ({raw_material_id,quantity,wastage_percent})) : null,
        p_links: editGroups && supportsComponentGroups ? unitRows.map(({unit_id,quantity}) => ({unit_id,quantity})) : null,
        p_expected_legacy: editLegacy && supportsComposition ? initialLegacy.current : null,
        p_legacy: editLegacy && supportsComposition ? legacyRows : null,
      });
      if (error || !data?.success || data.product_id !== editing.id) { show(error?.message || data?.detail || data?.error || 'PRODUCT_NOT_SAVED', 'error'); return; }
      await logAudit('update', 'products', editing.id, { name: form.name });
    } else {
      const createInput: CreateProductInput = {
        p_name: payload.name,
        p_name_en: payload.name_en || null,
        p_barcode: payload.barcode,
        p_sku: payload.sku,
        p_category_id: payload.category_id || null,
        p_branch_id: effectiveBranch,
        p_description: payload.description || null,
        p_image_url: payload.image_url || null,
        p_cost_price: payload.cost_price,
        p_sale_price: payload.sale_price,
        p_wholesale_price: payload.wholesale_price,
        p_low_stock_threshold: payload.low_stock_threshold,
        p_min_stock: payload.min_stock,
        p_max_stock: payload.max_stock,
        p_reorder_point: payload.reorder_point,
        p_product_type: payload.product_type,
        p_is_active: payload.is_active,
        p_units: unitPayload.length > 0 ? unitPayload : null,
        p_unit_links: supportsComponentGroups && unitRows.length > 0 ? unitRows.map(({ unit_id, quantity }) => ({ unit_id, quantity })) : null,
      };
      const { data, error } = await api.catalog.createProductOperational({
        p_product: { ...createInput, p_business_attributes: businessAttributes, p_legacy_components: legacyRows },
        p_items: rawRows.map(({ raw_material_id, quantity, wastage_percent }) => ({ raw_material_id, quantity, wastage_percent })),
      });
      if (error || !data?.success || !data.product_id) { show(error?.message || data?.error || 'PRODUCT_CREATE_FAILED', 'error'); return; }
    }
    show(t('saveSuccess'), 'success');
    setModalOpen(false);
    setIngredientsModalOpen(false);
    if (addAnother && !editing) {
      // Same editor and branch: the options hooks do not run again.
      resetNewProduct(effectiveBranch, true);
      focusNextBarcode.current = true;
    } else {
      setQuickModalOpen(false);
    }
    reloadProducts();
    await invalidatePosCatalogCache(effectiveBranch);
    await loadLiveProductCosts();
    if (editing) returnToLinkedDetail();
  };

  const save = async (addAnother = false) => {
    if (saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    try {
      await saveProduct(addAnother);
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  const addComponentRow = () => { if (!componentSel || !Number.isFinite(componentQty) || componentQty <= 0 || !availableToAdd.some(row => row.product_id === componentSel)) { show(t('required'), 'error'); return; } setProductComponents(prev => [...prev, { component_product_id: componentSel, quantity: componentQty }]); setForm(prev => ({ ...prev, product_type: 'manufactured' })); setComponentSel(''); setComponentQty(1); };
  const updateComponentQty = (i: number, qty: number) => setProductComponents(productComponents.map((c, idx) => idx === i ? { ...c, quantity: qty } : c));
  const removeComponentRow = (i: number) => { const next = productComponents.filter((_, idx) => idx !== i); setProductComponents(next); if (!next.length && !recipeIngredients.length && !linkedInventoryUnits.length) setForm(prev => ({ ...prev, product_type: 'ready' })); };
  const addDirectRawIngredient = () => {
    if (!rawMaterialSel || !can('recipes.manage')) return;
    const material = rawMaterialOptions.find((row) => row.id === rawMaterialSel);
    if (!material || recipeIngredients.some((row) => row.raw_material_id === rawMaterialSel) || !Number.isFinite(rawMaterialQty) || rawMaterialQty <= 0) return;
    setForm(f => ({ ...f, product_type: 'manufactured' }));
    setRecipeIngredients([...recipeIngredients, {
      raw_material_id: material.id,
      quantity: Math.max(0.0001, rawMaterialQty) * positiveRecipeYield(recipeYield),
      wastage_percent: Math.max(0, rawMaterialWaste),
      raw_material: { name: material.name },
    }]);
    setRawMaterialSel('');
    setRawMaterialQty(1);
    setRawMaterialWaste(0);
  };
  const updateDirectRawIngredient = (index: number, patch: Partial<OperationalIngredient>) => {
    if (!can('recipes.manage')) return;
    setRecipeIngredients(recipeIngredients.map((row, i) => i === index ? { ...row, ...patch } : row));
  };
  const removeDirectRawIngredient = (index: number) => {
    if (!can('recipes.manage')) return;
    setRecipeIngredients(recipeIngredients.filter((_, i) => i !== index));
    if (recipeIngredients.length === 1 && !linkedInventoryUnits.length && !productComponents.length) setForm(f=>({...f,product_type:'ready'}));
  };

  const addLinkedInventoryUnit = () => {
    if (!linkedUnitSel) { show(t('required'), 'error'); return; }
    const unit = manufacturedInventoryUnits.find((item) => item.id === linkedUnitSel);
    if (!unit || linkedInventoryUnits.some((row) => row.unit_id === linkedUnitSel)) return;
    if (!Number.isFinite(linkedUnitQty) || linkedUnitQty <= 0 || unit.branch_id !== form.branch_id) return;
    setLinkedInventoryUnits([...linkedInventoryUnits, { unit_id: unit.id, quantity: linkedUnitQty, unit }]);
    setForm(f => ({ ...f, product_type: 'manufactured' }));
    setLinkedUnitSel('');
    setLinkedUnitQty(1);
  };
  const updateLinkedInventoryUnitQty = (i: number, qty: number) => setLinkedInventoryUnits(linkedInventoryUnits.map((row, idx) => idx === i ? { ...row, quantity: qty } : row));
  const removeLinkedInventoryUnit = (i: number) => {
    setLinkedInventoryUnits(linkedInventoryUnits.filter((_, idx) => idx !== i));
    if (linkedInventoryUnits.length === 1 && !recipeIngredients.length && !productComponents.length) setForm(f => ({ ...f, product_type: 'ready' }));
  };

  const remove = async () => {
    if (!deleteId || !can('products.delete')) return;
    const product = products.find(row => row.id === deleteId);
    if (!product?.branch_id) {
      show(lang === 'ar' ? 'الصنف لم يعد متاحًا في القائمة. حدّث القائمة وحاول مرة أخرى.' : 'This product is no longer in the list. Refresh and try again.', 'warning');
      return;
    }
    const { id, branch_id: branchId } = product;
    const unchanged = lang === 'ar'
      ? 'لم يتم تغيير الصنف. راجع صلاحيات الفرع وحالة الصنف ثم أعد المحاولة.'
      : 'The product was not changed. Check your branch permissions and the product status.';
    const { data: result, error } = await supabase.rpc('delete_or_archive_product', {
      p_product_id: id,
      p_branch_id: branchId,
    });
    const outcome = result as { success?: boolean; action?: 'deleted' | 'archived'; product_id?: string; error?: string } | null;
    if (error || !outcome?.success || outcome.product_id !== id || !['deleted', 'archived'].includes(outcome.action || '')) {
      show(error?.message || outcome?.error || unchanged, 'error');
      return;
    }
    if (outcome.action === 'archived') {
      show(lang === 'ar' ? 'تمت إزالة الصنف من الكتالوج النشط. الفواتير والحركات السابقة محفوظة.' : 'Removed from the active catalog. Historical invoices and movements are preserved.', 'success');
      await logAudit('update', 'products', id, { is_active: false, reason: 'referenced_record_archived' });
    } else {
      show(t('deleteSuccess'), 'success');
      await logAudit('delete', 'products', id);
    }
    setDeleteId(null);
    await invalidatePosCatalogCache(branchId);
    reloadProducts();
  };

  const handleExport = async () => {
    const all = await fetchAllProducts();
    exportToExcel(all.map(p => ({ Name: p.name, NameEn: p.name_en || '', Barcode: p.barcode || '', SKU: p.sku || '', ProductType: p.product_type || 'ready', CostPrice: liveProductCosts[p.id] ?? p.cost_price, SalePrice: p.sale_price, WholesalePrice: p.wholesale_price, Category: productCategoryName(p), Active: p.is_active, LowStockThreshold: p.low_stock_threshold, MinStock: p.min_stock ?? 0, MaxStock: p.max_stock ?? 0, ReorderPoint: p.reorder_point ?? 0, BusinessAttributes: JSON.stringify(p.business_attributes || {}) })), 'products');
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    if (!branchFilter) { show(lang === 'ar' ? 'اختر الفرع قبل استيراد المنتجات' : 'Select a branch before importing products', 'error'); e.target.value = ''; return; }
    try {
      const rows = await importFromExcel(file);
      const payload = rows.map((r) => ({ name: String(r.Name || r.name || ''), name_en: String(r.NameEn || r.name_en || ''), barcode: String(r.Barcode || r.barcode || ''), sku: String(r.SKU || r.sku || ''), product_type: String(r.ProductType || r.product_type || 'ready') === 'manufactured' ? 'manufactured' as const : 'ready' as const, cost_price: Number(r.CostPrice || r.cost_price || 0), sale_price: Number(r.SalePrice || r.sale_price || 0), wholesale_price: Number(r.WholesalePrice || r.wholesale_price || 0), is_active: true, low_stock_threshold: Number(r.LowStockThreshold || 5), min_stock: Number(r.MinStock || r.min_stock || 0), max_stock: Number(r.MaxStock || r.max_stock || 0), reorder_point: Number(r.ReorderPoint || r.reorder_point || 0), business_attributes: parseBusinessAttributes(r.BusinessAttributes ?? r.business_attributes, productBusinessFieldKeys), branch_id: branchFilter })).filter(r => r.name);
      if (payload.length === 0) { show('No valid rows', 'error'); return; }
      const { error } = await supabase.from('products').insert(payload);
      if (error) show(error.message, 'error'); else { show(`${payload.length} ${t('import')} OK`, 'success'); await invalidatePosCatalogCache(branchFilter); reloadProducts(); }
    } catch (err) { show(String(err), 'error'); }
  };

  const showCode = (kind: 'barcode' | 'qr', product: Product) => {
    setCodeStatus('loading');
    setQrDataUrl('');
    setCodePreview({ kind, product });
  };
  const closeCodePreview = useCallback(() => setCodePreview(null), []);
  const addUnit = () => setUnits([...units, { id: '', product_id: '', unit_name: 'box', unit_name_en: 'box', conversion_factor: 10, sale_price: 0, cost_price: 0, barcode: '', is_base: false, created_at: '' }]);
  const updateUnit = (i: number, field: keyof ProductUnit, value: string | number | boolean) => setUnits(units.map((u, idx) => idx === i ? { ...u, [field]: value } : u));
  const removeUnit = (i: number) => setUnits(units.filter((_, idx) => idx !== i));

  const columns: Column<Product>[] = [
    { key: 'name', header: t('productName'), render: (p) => <div className="flex items-center gap-2"><div className="w-9 h-9 rounded-lg bg-ui-page-alt flex items-center justify-center flex-shrink-0">{p.image_url ? <ProductImage src={p.image_url} name={p.name} category={productCategoryName(p)} className="h-full w-full rounded-lg bg-white" imgClassName="h-full w-full rounded-lg bg-white object-contain p-0.5" positionX={p.image_position_x} positionY={p.image_position_y} zoom={p.image_zoom} /> : <BarcodeIcon className="w-4 h-4 text-ui-subtle" />}</div><div><p className="font-medium text-ui-text"><Link to={detailPath(p.id)} onClick={event => event.stopPropagation()}>{p.name}</Link></p>{productSpecSummary(p) && <p className="text-xs text-ui-subtle">{productSpecSummary(p)}</p>}<p className="text-xs text-ui-subtle"><bdi dir="ltr">{p.barcode || '-'}</bdi>{p.sku && <> · <bdi dir="ltr">SKU: {p.sku}</bdi></>}</p></div>{p.product_type === 'manufactured' && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400">{lang === 'ar' ? 'بمكونات' : 'With components'}</span>}</div> },
    { key: 'category', header: t('category'), render: (p) => productCategoryName(p) || '-' },
    { key: 'branch', header: t('branch'), render: (p) => <BranchBadge name={branchLabel(p.branch_id)} /> },
    { key: 'cost_price', header: t('costPrice'), render: (p) => {
      const cost = liveProductCosts[p.id] ?? p.cost_price;
      return <span title={p.product_type === 'manufactured' ? (lang === 'ar' ? 'تكلفة محسوبة من المكونات الحالية' : 'Calculated from current components') : undefined}>{formatFinancialCurrency(cost, currency, lang)}</span>;
    } },
    { key: 'sale_price', header: t('salePrice'), render: (p) => <span className="font-semibold text-brand-600 dark:text-brand-400">{formatCurrency(p.sale_price, currency, lang)}</span> },
    { key: 'wholesale_price', header: t('wholesalePrice'), render: (p) => formatCurrency(p.wholesale_price, currency, lang) },
    { key: 'is_active', header: t('status'), render: (p) => <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.is_active ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-page-alt text-ui-subtle dark:text-ui-subtle'}`}>{p.is_active ? t('active') : t('inactive')}</span> },
    { key: 'actions', header: t('actions'), render: (p) => <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}><button onClick={() => showCode('barcode', p)} className="p-1.5 rounded-md hover:bg-ui-page-alt text-ui-subtle" title={t('barcode')}><BarcodeIcon className="w-4 h-4" /></button><button onClick={() => showCode('qr', p)} className="p-1.5 rounded-md hover:bg-ui-page-alt text-ui-subtle" title={t('generateQR')}><QrCode className="w-4 h-4" /></button>{can('products.edit') && <button onClick={() => openEdit(p)} className="ui-icon-action ui-icon-action-info" title={t('edit')}><Edit2 className="w-4 h-4" /></button>}{can('products.delete') && <button onClick={() => setDeleteId(p.id)} className="ui-icon-action ui-icon-action-danger" title={t('delete')}><Trash2 className="w-4 h-4" /></button>}</div> },
  ];

  const directIngredientFields = <>
          <div className="space-y-2">
            {recipeIngredients.map((row,i)=><div key={row.raw_material_id} className="flex items-end gap-2 rounded-xl border border-ui-border p-2">
              <div className="min-w-0 flex-1 text-sm font-semibold text-ui-text">{row.raw_material?.name || rawMaterialOptions.find(x=>x.id===row.raw_material_id)?.name}</div>
              <Input label={lang==='ar'?'الكمية':'Qty'} type="number" min={0.0001} step={0.0001}
                value={row.quantity / positiveRecipeYield(recipeYield)} className="w-28"
                disabled={!can('recipes.manage')}
                onChange={e=>updateDirectRawIngredient(i,{quantity:(Number(e.target.value)||0)*positiveRecipeYield(recipeYield)})}/>
              {can('recipes.manage') && <button type="button" className="p-2 text-ui-danger" onClick={()=>removeDirectRawIngredient(i)} aria-label={lang==='ar'?'حذف المكون':'Remove ingredient'}><Trash2 className="h-4 w-4"/></button>}
            </div>)}
          </div>
          {can('recipes.manage') && <div className="grid gap-2 sm:grid-cols-[1fr_100px_auto] sm:items-end">
            <Select label={lang==='ar'?'إضافة خامة':'Add ingredient'} value={rawMaterialSel} onChange={e=>setRawMaterialSel(e.target.value)}>
              <option value="">{lang==='ar'?'اختر خامة':'Choose ingredient'}</option>
              {availableRawMaterialsToAdd.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
            <Input label={lang==='ar'?'الكمية':'Qty'} type="number" min="0.0001" step="0.0001"
              value={rawMaterialQty} onChange={e=>setRawMaterialQty(Number(e.target.value)||0)}/>
            <Button variant="outline" onClick={()=>{
              if (!rawMaterialSel || rawMaterialQty<=0) return;
              addDirectRawIngredient();
              setForm(f=>({...f,product_type:'manufactured'}));
            }} disabled={!rawMaterialSel || rawMaterialQty<=0}><Plus className="h-4 w-4"/>{t('add')}</Button>
          </div>}
          {!rawMaterialOptions.length && <p className="text-xs text-ui-muted">{lang==='ar'?'لا توجد خامات مسجلة في هذا الفرع. أضف الخامات من المخزون أولاً.':'No branch raw materials available. Register ingredients in inventory first.'}</p>}
  </>;

  const manufacturedIngredientFields = supportsComponentGroups && <div className="space-y-3" data-testid="product-manufactured-components">
    <h3 className="font-semibold">{lang === 'ar' ? 'المصنّعات / مجموعات المكونات' : 'Manufactured component groups'}</h3>
    {linkedInventoryUnits.map((row, i) => <div key={row.unit_id} className="flex items-end gap-2 rounded-xl border border-ui-border p-2">
      <span className="min-w-0 flex-1 text-sm font-semibold">{row.unit?.name || manufacturedInventoryUnits.find(unit => unit.id === row.unit_id)?.name || row.unit_id}</span>
      <Input label={lang === 'ar' ? 'الكمية' : 'Qty'} type="number" min={0.0001} step={0.0001} value={row.quantity} onChange={e => updateLinkedInventoryUnitQty(i, Number(e.target.value))} className="w-28" />
      <button type="button" aria-label={lang === 'ar' ? 'حذف المصنّع' : 'Remove manufactured component'} onClick={() => removeLinkedInventoryUnit(i)} className="p-2 text-ui-danger"><Trash2 className="w-4 h-4" /></button>
    </div>)}
    <div className="grid gap-2 sm:grid-cols-[1fr_100px_auto] sm:items-end">
      <Select label={lang === 'ar' ? 'إضافة مصنّع' : 'Add manufactured component'} value={linkedUnitSel} onChange={e => setLinkedUnitSel(e.target.value)}>
        <option value="">{lang === 'ar' ? 'اختر مصنّعًا' : 'Choose manufactured component'}</option>
        {availableManufacturedToAdd.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </Select>
      <Input label={lang === 'ar' ? 'الكمية' : 'Qty'} type="number" min={0.0001} step={0.0001} value={linkedUnitQty} onChange={e => setLinkedUnitQty(Number(e.target.value))} />
      <Button type="button" variant="outline" onClick={addLinkedInventoryUnit} disabled={!linkedUnitSel || linkedUnitQty <= 0}><Plus className="w-4 h-4" />{t('add')}</Button>
    </div>
    {!manufacturedInventoryUnits.length && <p className="text-xs text-ui-muted">{lang === 'ar' ? 'لا توجد مصنّعات نشطة متاحة للفرع الحالي.' : 'No active manufactured groups available for this branch.'}</p>}
  </div>;

  const displayedProducts = useMemo(() => {
    const byCat = categoryFilter === 'all' ? filtered : filtered.filter((p) => (p.category_id || 'uncategorized') === categoryFilter);
    const byType = composedOnly ? byCat.filter((p) => p.product_type === 'manufactured') : byCat;
    if (sortBy === 'name') return [...byType].sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'price-desc') return [...byType].sort((a, b) => Number(b.sale_price || 0) - Number(a.sale_price || 0));
    if (sortBy === 'price-asc') return [...byType].sort((a, b) => Number(a.sale_price || 0) - Number(b.sale_price || 0));
    return byType;
  }, [filtered, categoryFilter, composedOnly, sortBy]);
  const activeCount = useMemo(() => filtered.filter((p) => p.is_active).length, [filtered]);
  const formatCatalogCount = (value: number) => value === 0 ? '0' : formatNumber(value, 0);
  const manufacturedCount = useMemo(() => filtered.filter((p) => p.product_type === 'manufactured').length, [filtered]);

  const editLinkedProduct = searchParams.get('editProduct') === '1';
  const editorBusy = modalOpen || quickModalOpen || ingredientsModalOpen || catalogToolsOpen ||
    !!manualBatchBranch || !!barcodeImportBranch || !!imageImportBranch || !!deleteId || !!codePreview || imageAdjustOpen || saving ||
    openingProduct.current || saveLock.current;
  useEffect(() => {
    if (!editLinkedProduct || !record.id || !branchFilter || !can('products.edit')) return;
    const target = products.find(p => p.id === record.id && p.branch_id === branchFilter);
    if (!target) return;
    const next = new URLSearchParams(searchParams);
    const returnToDetail = next.get('returnToDetail') === '1';
    next.delete('editProduct');
    next.delete('returnToDetail');
    setSearchParams(next, { replace: true });
    if (!editorBusy) void openEdit(target, returnToDetail);
    // Open once, only when the filtered row for this branch has loaded.
    // Do not overwrite an existing editor if a second link is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchFilter, can, editLinkedProduct, editorBusy, products, record.id, searchParams]);

  useQuickCreateIntent({
    ready: !editLinkedProduct && !branchesLoading && !!branchFilter &&
      branches.some(branch => branch.id === branchFilter) && categorySnapshot?.branch === branchFilter,
    allowed: can('products.create'),
    blocked: editorBusy || !!record.id,
    open: openAdd,
  });

  const productToolItems = useMemo(() => ([
    { route: APP_ROUTES.pricing, ar: 'التسعير', en: 'Pricing', allowed: can('products.view') },
    { route: APP_ROUTES.productModifiers, ar: 'مجموعات الإضافات', en: 'Modifier groups', allowed: can('products.modifiers.manage') },
    { route: APP_ROUTES.productModifierOptions, ar: 'خيارات الإضافات', en: 'Modifier options', allowed: can('products.modifiers.manage') },
    { route: APP_ROUTES.categories, ar: 'التصنيفات', en: 'Categories', allowed: can('categories.view') },
    { route: APP_ROUTES.inventoryUnits, ar: 'مجموعات المكونات', en: 'Component groups', allowed: can('raw_materials.view') },
  ] as const).filter((item) => item.allowed && canAccessPath(item.route)), [can, canAccessPath]);

  return (
    <DesignSurface testId="products-page">
      {record.id && <RecordFocus onClear={record.clear} />}
      <DesignPageHeader
        title={itemLabel}
        subtitle={lang === 'ar' ? 'إدارة الأصناف والأسعار والتصنيفات والمكونات' : 'Manage finished goods, pricing, categories and compositions'}
        actions={<>
          {can('products.create') && <Button size="sm" onClick={openAdd} data-testid="products-add"><Plus className="w-4 h-4" /> {t('add')}</Button>}
          {can('products.view')&&can('products.create')&&can('products.import')&&<Button variant="outline" size="sm" disabled={!user?.id||!branchFilter||categorySnapshot?.branch!==branchFilter} data-testid="products-add-batch" onClick={()=>{if(branchFilter&&user?.id)setManualBatchIntent({branchId:branchFilter,actorId:user.id});}}>{lang==='ar'?'إضافة عدة أصناف':'Add multiple products'}</Button>}
          {(productToolItems.length > 0 || can('products.import') || can('products.export')) &&
            <Button variant="outline" size="sm" onClick={() => setCatalogToolsOpen(true)} data-testid="products-tools"><SlidersHorizontal className="w-4 h-4" /> {lang === 'ar' ? 'أدوات الأصناف' : 'Catalog tools'}</Button>}
        </>}
      />
      <WorkspaceControls><div data-testid="products-search-panel" className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-xl border border-ui-border-strong bg-ui-page-alt p-2 sm:w-auto">
            <DesignSearch value={search} onChange={setSearch} onSubmitSearch={submitSearch} placeholder={t('search')} label={t('search')} testId="products-search" className="w-full sm:w-56 [&_input]:min-h-11" />
            <div className="inline-flex items-center gap-1 rounded-full border border-ui-border bg-ui-page-alt p-1" role="group" aria-label={lang === 'ar' ? 'طريقة العرض' : 'View mode'}>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-pressed={viewMode === 'grid'}
                title={lang === 'ar' ? 'عرض الشبكة' : 'Grid view'}
                className={`grid h-11 w-11 place-items-center rounded-full transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ring ${viewMode === 'grid' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}
              >
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-pressed={viewMode === 'list'}
                title={lang === 'ar' ? 'عرض الجدول' : 'List view'}
                className={`grid h-11 w-11 place-items-center rounded-full transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ring ${viewMode === 'list' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}
              >
                <List className="h-4 w-4" />
              </button>
            </div>
        <label className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-xl border border-ui-border-strong bg-ui-surface px-2.5 text-xs text-ui-text">
          <span>{t('category')}</span>
          <select aria-label={t('category')} className="min-h-11 min-w-0 max-w-36 bg-ui-surface text-ui-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ring" value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
            <option value="all">{t('all')}</option>
            {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </label>
        {(search || categoryFilter !== 'all' || composedOnly || showInactive || sortBy !== 'newest') && (
          <button type="button" className="min-h-11 rounded-lg px-2 text-xs font-semibold text-ui-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ring"
            onClick={() => { clearSearch(); setCategoryFilter('all'); setComposedOnly(false); setShowInactive(false); setSortBy('newest'); }}>
            {lang === 'ar' ? 'مسح الفلاتر' : 'Clear filters'}
          </button>
        )}
      </div></WorkspaceControls>
      <WorkspaceControls filters active={composedOnly || showInactive || sortBy !== 'newest'}>
        <div className="grid gap-2 rounded-xl border border-ui-border-strong bg-ui-page-alt p-2">
          <label className="grid gap-1 text-sm font-medium text-ui-text">
            {lang === 'ar' ? 'الترتيب' : 'Sort by'}
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'newest' | 'name' | 'price-desc' | 'price-asc')}
                aria-label={lang === 'ar' ? 'ترتيب المنتجات' : 'Sort products'}
                className="min-h-11 w-full min-w-0 rounded-lg border border-ui-border-strong bg-ui-surface px-2 text-sm text-ui-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ring"
              >
                <option value="newest">{lang === 'ar' ? 'الأحدث' : 'Newest'}</option>
                <option value="name">{lang === 'ar' ? 'الاسم أ-ي' : 'Name A–Z'}</option>
                <option value="price-desc">{lang === 'ar' ? 'الأعلى سعراً' : 'Price: High–Low'}</option>
                <option value="price-asc">{lang === 'ar' ? 'الأقل سعراً' : 'Price: Low–High'}</option>
              </select>
          </label>
          {!record.id && <label className="flex min-h-11 items-center gap-2 text-sm text-ui-text">
            <input type="checkbox" checked={showInactive} onChange={event => setShowInactive(event.target.checked)} />
            {lang === 'ar' ? 'إظهار الأصناف غير النشطة' : 'Show inactive items'}
          </label>}
          {supportsComposition && <label className="flex min-h-11 items-center gap-2 text-sm text-ui-text">
            <input type="checkbox" checked={composedOnly} onChange={event => setComposedOnly(event.target.checked)} />
            {lang === 'ar' ? 'أصناف بمكونات فقط' : 'Items with components only'}
          </label>}
        </div>
      </WorkspaceControls>
      <section className="premier-refresh-stagger dashboard-fill-grid grid gap-2.5">
        <StatCard
          title={lang === 'ar' ? 'الأصناف المعروضة' : 'Catalog SKUs'}
          value={formatCatalogCount(filtered.length)}
          icon={<Package className="h-4 w-4" />}
          color="brand"
          trend={lang === 'ar' ? `${categories.length} تصنيف` : `${categories.length} categories`}
        />
        <StatCard
          title={lang === 'ar' ? 'الأصناف النشطة' : 'Active items'}
          value={formatCatalogCount(activeCount)}
          icon={<CheckCircle2 className="h-4 w-4" />}
          color="green"
        />
        <StatCard
          title={lang === 'ar' ? 'أصناف بمكونات' : 'With components'}
          value={formatCatalogCount(manufacturedCount)}
          icon={<Layers className="h-4 w-4" />}
          color="blue"
        />
        <StatCard
          title={lang === 'ar' ? 'التصنيفات' : 'Categories'}
          value={formatCatalogCount(categories.length)}
          icon={<Tag className="h-4 w-4" />}
          color="amber"
        />
      </section>
      <DesignListPanel testId="products-table-panel" busy={loading || loadingMore} footer={
        <DesignPagination loaded={products.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />
      }>
        {productListError && <p role="alert" className="mb-3 text-sm text-ui-danger">{lang === 'ar' ? 'تعذّر تحديث قائمة الأصناف:' : 'Could not refresh the product list:'} {productListError}</p>}
        {viewMode === 'grid' ? (
          loading ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-72 animate-pulse rounded-[20px] border border-ui-border bg-ui-page-alt" />
              ))}
            </div>
          ) : displayedProducts.length === 0 ? (
            <div className="rounded-[20px] border border-dashed border-ui-border bg-ui-page-alt/60 py-14 text-center text-sm text-ui-muted">
              {t('noData')}
            </div>
          ) : (
            <div className="premier-refresh-stagger grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {displayedProducts.map((p) => {
                const cost = liveProductCosts[p.id] ?? p.cost_price;
                const marginPct = p.sale_price > 0 ? Math.max(0, Math.min(100, ((p.sale_price - cost) / p.sale_price) * 100)) : 0;
                const catName = productCategoryName(p);
                return (
                  <article
                    key={p.id}
                    onClick={() => navigate(detailPath(p.id))}
                    className="premier-refresh-subcard group flex h-full min-w-0 cursor-pointer flex-col justify-between overflow-hidden p-4"
                  >
                    <div>
                      <div className="relative mb-3.5 flex h-44 w-full items-center justify-center overflow-hidden rounded-[16px] bg-[#e9ede8] dark:bg-ui-surface">
                        {p.image_url ? (
                          <ProductImage
                            src={p.image_url}
                            name={p.name}
                            category={catName}
                            className="h-full w-full transition-transform duration-300 ease-[var(--ui-ease)] group-hover:scale-[1.03]"
                            imgClassName="h-full w-full object-cover"
                            positionX={p.image_position_x}
                            positionY={p.image_position_y}
                            zoom={p.image_zoom}
                          />
                        ) : (
                          <Package className="h-10 w-10 text-ui-subtle/60" />
                        )}
                        <div className="absolute start-2.5 top-2.5 flex flex-wrap gap-1.5">
                          <Badge variant={p.is_active ? 'success' : 'default'} size="sm">
                            {p.is_active ? t('active') : t('inactive')}
                          </Badge>
                          {p.product_type === 'manufactured' && (
                            <Badge variant="primary" size="sm">
                              {lang === 'ar' ? 'بمكونات' : 'Composed'}
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[15px] font-semibold text-ui-text group-hover:text-ui-primary"><Link to={detailPath(p.id)} onClick={event => event.stopPropagation()}>{p.name}</Link></h3>
                          <p className="mt-0.5 truncate text-xs text-ui-muted">{[p.sku, branchLabel(p.branch_id)].filter(Boolean).join(' · ') || '—'}</p>
                          {p.barcode && <p className="mt-0.5 break-all text-xs text-ui-muted">{t('barcode')}: <bdi>{p.barcode}</bdi></p>}
                        </div>
                        {catName && <Badge variant="info" size="sm" className="shrink-0">{catName}</Badge>}
                      </div>
                    </div>

                    <div className="mt-3.5">
                      <div className="grid grid-cols-2 gap-3 border-t border-ui-border pt-3">
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-medium text-ui-subtle">{t('salePrice')}</p>
                          <p className="mt-0.5 truncate text-base font-bold text-ui-primary tabular-nums">{formatCurrency(p.sale_price, currency, lang)}</p>
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-medium text-ui-subtle">{t('costPrice')}</p>
                          <p className="mt-0.5 truncate text-sm font-semibold text-ui-text tabular-nums">{formatFinancialCurrency(cost, currency, lang)}</p>
                        </div>
                      </div>

                      <div className="mt-2.5 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-ui-muted">
                          <span>{lang === 'ar' ? 'الربحية' : 'Margin'}</span>
                          <span className="font-semibold tabular-nums text-ui-text">{marginPct.toFixed(0)}%</span>
                        </div>
                        <WorkspaceMeter value={marginPct} max={100} tone={marginPct >= 30 ? 'success' : marginPct >= 10 ? 'primary' : 'warning'} height="xs" />
                      </div>

                      <div className="mt-3 flex items-center justify-end gap-1 border-t border-ui-border pt-2.5" onClick={(e) => e.stopPropagation()}>
                        <button type="button" onClick={() => navigate(detailPath(p.id))} className="ui-icon-action" title={lang === 'ar' ? 'صفحة الصنف' : 'Product details'}><Eye className="h-4 w-4" /></button>
                        <button type="button" onClick={() => showCode('barcode', p)} className="ui-icon-action" title={t('barcode')}><BarcodeIcon className="h-4 w-4" /></button>
                        <button type="button" onClick={() => showCode('qr', p)} className="ui-icon-action" title={t('generateQR')}><QrCode className="h-4 w-4" /></button>
                        {can('products.edit') && <button type="button" onClick={() => openEdit(p)} className="ui-icon-action ui-icon-action-info" title={t('edit')}><Edit2 className="h-4 w-4" /></button>}
                        {can('products.delete') && <button type="button" onClick={() => setDeleteId(p.id)} className="ui-icon-action ui-icon-action-danger" title={t('delete')}><Trash2 className="h-4 w-4" /></button>}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : (
          <div className="min-w-0 [&_thead_th]:border-b [&_thead_th]:border-ui-border-strong [&_thead_th]:bg-ui-primary-soft [&_tbody]:divide-ui-border-strong">
            <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={displayedProducts} loading={loading} emptyMessage={t('noData')}
              internalScroll={needsListViewport({ rowCount: displayedProducts.length, hasMore, busy: loading || loadingMore })}
              onRowClick={p => navigate(detailPath(p.id))} />
          </div>
        )}
      </DesignListPanel>
      <Modal open={quickModalOpen} onClose={closeProductEditor}
        title={editing ? (lang === 'ar' ? 'تعديل المنتج' : 'Edit product') : (lang === 'ar' ? 'منتج جديد' : 'New product')} size="md">
        <div className="space-y-4" data-testid="product-quick-editor" ref={quickEditorRef}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Input label={lang === 'ar' ? 'اسم المنتج' : 'Product name'} required
                value={form.name} onChange={e => setForm(f => ({...f,name:e.target.value}))}
                data-testid="quick-product-name"/>
            </div>
            <div className="sm:col-span-2">
              <Input label={t('barcode')} value={form.barcode}
                onChange={e => setForm(f => ({...f,barcode:e.target.value}))}
                onKeyDown={e => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  e.stopPropagation();
                  quickEditorRef.current?.querySelector<HTMLInputElement>('[data-testid="quick-product-name"]')?.focus();
                }}
                autoComplete="off" spellCheck={false} data-testid="quick-product-barcode"/>
            </div>
            <Select label={lang === 'ar' ? 'التصنيف' : 'Category'} value={form.category_id}
              onChange={e => setForm(f=>({...f,category_id:e.target.value}))}>
              <option value="">{lang === 'ar' ? 'بدون تصنيف' : 'Uncategorized'}</option>
              {categories.filter(cat=>!form.branch_id || cat.branch_id===form.branch_id).map(cat=><option key={cat.id} value={cat.id}>{cat.name}</option>)}
            </Select>
            <Input label={lang === 'ar' ? 'سعر البيع' : 'Price'} type="number" step="0.01" min="0"
              value={form.sale_price} onChange={e=>setForm(f=>({...f,sale_price:Number(e.target.value)||0}))}/>
            <div className="sm:col-span-2">
              <Textarea label={lang === 'ar' ? 'وصف يظهر للعملاء' : 'Customer-facing description'}
                value={form.description} onChange={e=>setForm(f=>({...f,description:e.target.value}))} rows={2}/>
            </div>
            <div className="sm:col-span-2">
              <Input label={lang === 'ar' ? 'رابط صورة المنتج' : 'Product image URL'}
                value={form.image_url} onChange={e=>setForm(f=>({...f,image_url:e.target.value}))}/>
              {form.image_url && <div className="mt-2 h-28 overflow-hidden rounded-xl bg-ui-page-alt">
                <ProductImage src={form.image_url} name={form.name} className="h-full w-full"
                  imgClassName="h-full w-full object-contain"/>
              </div>}
            </div>
            {!branchFilter && <Select label={t('branch')} value={form.branch_id}
              onChange={e=>{
                setForm(f=>({...f,branch_id:e.target.value,category_id:'',product_type:'ready'}));
                setRecipeIngredients([]);
                setRawMaterialSel('');
                setLinkedInventoryUnits([]);
                setLinkedUnitSel('');
              }}>
              <option value="">{lang === 'ar' ? 'اختر الفرع' : 'Select branch'}</option>
              {branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>}
          </div>
          {!editing && supportsRawComposition && can('recipes.manage') && (
            <details className="rounded-xl border border-ui-border p-3" open={recipeIngredients.length > 0 || undefined}>
              <summary className="cursor-pointer font-semibold">{lang === 'ar' ? 'بمكونات · أضف الخامات' : 'With ingredients · add raw materials'}</summary>
              <p className="my-2 text-sm text-ui-muted">{lang === 'ar' ? 'حدد كمية الخامة لكل وحدة بيع.' : 'Set the ingredient quantity per sale unit.'}</p>
              {directIngredientFields}
            </details>
          )}
          {!editing && manufacturedIngredientFields}
          <div className="flex flex-wrap gap-2 rounded-xl border border-ui-border bg-ui-page-alt p-3">
            {editing && supportsComposition && <Button size="sm" variant="outline" onClick={() => {
              setQuickModalOpen(false);setIngredientsModalOpen(true);
            }}>{lang === 'ar' ? `المكونات (${recipeIngredients.length+linkedInventoryUnits.length+productComponents.length})` : `Ingredients (${recipeIngredients.length+linkedInventoryUnits.length+productComponents.length})`}</Button>}
            <Button size="sm" variant="outline" onClick={()=>{
              setQuickModalOpen(false);setEditSection('basic');setModalOpen(true);
            }}>{lang === 'ar' ? 'تفاصيل إضافية' : 'Advanced details'}</Button>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={closeProductEditor} disabled={saving}>{t('cancel')}</Button>
            {!editing && <Button variant="outline" onClick={()=>void save(true)} disabled={saving || !form.name.trim() || !form.branch_id || form.sale_price<0}>
              {lang === 'ar' ? 'حفظ وإضافة صنف آخر' : 'Save and add another'}
            </Button>}
            <Button onClick={()=>void save()} disabled={saving || !form.name.trim() || !form.branch_id || form.sale_price<0}>{t('save')}</Button>
          </div>
        </div>
      </Modal>
      <Modal open={ingredientsModalOpen} onClose={() => {setIngredientsModalOpen(false);setQuickModalOpen(true);}}
        title={lang==='ar' ? 'مكونات المنتج' : 'Product ingredients'} size="md">
        <div className="space-y-4" data-testid="product-ingredients-quick-editor">
          <p className="text-sm text-ui-muted">{lang==='ar' ? 'اختر الخامة والكمية المستخدمة لكل وحدة بيع. يتم تطبيق المكونات على المخزون عند إرسال الطلب للمطبخ.' : 'Choose each ingredient and quantity per item. Inventory is consumed when sent to the kitchen.'}</p>
          {!can('recipes.manage') && <p className="rounded-lg bg-ui-warning-soft p-3 text-sm text-ui-warning">{lang==='ar'?'تحتاج صلاحية إدارة الوصفات لتعديل الخامات.':'Recipe permissions are required to edit raw ingredients.'}</p>}
          {supportsRawComposition && directIngredientFields}
          {manufacturedIngredientFields}
          {productComponents.length>0 && <p className="text-xs text-ui-muted">{lang==='ar'?'يوجد مكونات أو مجموعات متقدمة محفوظة، يمكن تعديلها من التفاصيل الإضافية.':'Existing advanced component groups can be edited under Advanced details.'}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={()=>{setIngredientsModalOpen(false);setQuickModalOpen(true);}}>{lang==='ar'?'رجوع':'Back'}</Button>
            <Button onClick={()=>void save()} disabled={saving}>{t('save')}</Button>
          </div>
        </div>
      </Modal>
      <Modal open={modalOpen} onClose={closeProductEditor} title={editing ? (lang === 'ar' ? `تعديل: ${editing.name}` : `Edit: ${editing.name}`) : t('add')} size="xl">
        <div className="space-y-4">
          {editing && <div data-testid="product-edit-sections" className={`grid ${supportsComposition ? 'grid-cols-3' : 'grid-cols-2'} gap-2 rounded-xl bg-ui-page-alt p-1`}><button type="button" onClick={() => setEditSection('basic')} className={`rounded-lg px-3 py-2 text-sm font-bold transition ${editSection === 'basic' ? 'bg-ui-surface text-ui-primary shadow-sm' : 'text-ui-muted'}`}>{lang === 'ar' ? 'البيانات' : 'Details'}</button>{supportsComposition && <button type="button" onClick={() => setEditSection('components')} className={`rounded-lg px-3 py-2 text-sm font-bold transition ${editSection === 'components' ? 'bg-ui-surface text-ui-primary shadow-sm' : 'text-ui-muted'}`}>{lang === 'ar' ? 'المكونات' : 'Components'}</button>}<button type="button" onClick={() => setEditSection('units')} className={`rounded-lg px-3 py-2 text-sm font-bold transition ${editSection === 'units' ? 'bg-ui-surface text-ui-primary shadow-sm' : 'text-ui-muted'}`}>{lang === 'ar' ? 'وحدات البيع' : 'Sales units'}</button></div>}
          {editSection === 'basic' && <><div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label={t('productName')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            <Input label={t('nameEn')} value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} />
            <Input label={t('barcode')} value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
            <Input label={t('sku')} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
            <Select label={t('category')} value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}><option value="">--</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
            <div><label className="block text-sm font-medium text-ui-muted mb-1">{t('productType')}</label><div className={`grid ${supportsComposition ? 'grid-cols-2' : 'grid-cols-1'} gap-2`}><button type="button" onClick={() => setForm({ ...form, product_type: 'ready' })} className={`px-3 py-2.5 rounded-xl text-sm font-medium border transition-colors ${form.product_type === 'ready' ? 'bg-brand-600 text-white border-brand-600' : 'bg-ui-surface border-ui-border text-ui-text hover:border-brand-400'}`}>{supportsComposition ? t('withoutIngredients') : itemLabel}</button>{supportsComposition && <button type="button" onClick={() => setForm({ ...form, product_type: 'manufactured' })} className={`px-3 py-2.5 rounded-xl text-sm font-medium border transition-colors ${form.product_type === 'manufactured' ? 'bg-purple-600 text-white border-purple-600' : 'bg-ui-surface border-ui-border text-ui-text hover:border-purple-400'}`}>{t('withIngredients')}</button>}</div></div>
            {branchFilter ? <div><label className="block text-sm font-medium text-ui-muted mb-1">{t('branch')}</label><div className="min-h-11 flex items-center"><BranchBadge name={branchLabel(form.branch_id || branchFilter)} /></div></div> : <Select label={t('branch')} value={form.branch_id} disabled={!!editing} onChange={(e) => { setForm({ ...form, branch_id: e.target.value, category_id: '', product_type: 'ready' }); setRecipeIngredients([]); setLinkedInventoryUnits([]); setProductComponents([]); setRawMaterialSel(''); setLinkedUnitSel(''); setComponentSel(''); }}><option value="">--</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
            <div className="sm:col-span-2">
              <Input label={t('image') + ' URL'} value={form.image_url} onChange={(e) => setForm({ ...form, image_url: e.target.value, image_position_x: 0, image_position_y: 0, image_zoom: 1 })} />
              {form.image_url && (
                <div className="mt-2 flex items-center gap-3 rounded-xl border border-ui-border bg-ui-page-alt p-2">
                  <div className="h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-ui-border bg-white">
                    <ProductImage
                      src={form.image_url}
                      name={form.name}
                      category={categories.find((item) => item.id === form.category_id)?.name}
                      className="h-full w-full bg-white"
                      imgClassName="h-full w-full bg-white object-contain"
                      positionX={form.image_position_x}
                      positionY={form.image_position_y}
                      zoom={form.image_zoom}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-black text-ui-text">{lang === 'ar' ? 'عرض الصورة في شاشة البيع' : 'POS image preview'}</p>
                    <p className="mt-1 text-[11px] font-medium text-ui-subtle">{lang === 'ar' ? 'يمكنك سحب الصورة داخل المربع وتكبيرها أو تصغيرها.' : 'Drag the image inside the square and adjust its size.'}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => setImageAdjustOpen(true)} data-testid="products-image-adjust-button">
                    <Move className="h-4 w-4" />
                    {lang === 'ar' ? 'ضبط الصورة' : 'Adjust image'}
                  </Button>
                </div>
              )}
            </div>
            <Input label={t('costPrice')} type="number" step="0.01" value={form.cost_price || ''} onChange={(e) => setForm({ ...form, cost_price: parseFloat(e.target.value) || 0 })} />
            <Input label={t('salePrice')} type="number" step="0.01" value={form.sale_price || ''} onChange={(e) => setForm({ ...form, sale_price: parseFloat(e.target.value) || 0 })} />
            <Input label={t('wholesalePrice')} type="number" step="0.01" value={form.wholesale_price || ''} onChange={(e) => setForm({ ...form, wholesale_price: parseFloat(e.target.value) || 0 })} />
            <Input label={t('lowStockThreshold')} type="number" value={form.low_stock_threshold || ''} onChange={(e) => setForm({ ...form, low_stock_threshold: parseInt(e.target.value) || 0 })} />
            <Input label={t('minStock')} type="number" step="0.0001" value={form.min_stock || ''} onChange={(e) => setForm({ ...form, min_stock: parseFloat(e.target.value) || 0 })} />
            <Input label={t('maxStock')} type="number" step="0.0001" value={form.max_stock || ''} onChange={(e) => setForm({ ...form, max_stock: parseFloat(e.target.value) || 0 })} />
            <Input label={t('reorderPoint')} type="number" step="0.0001" value={form.reorder_point || ''} onChange={(e) => setForm({ ...form, reorder_point: parseFloat(e.target.value) || 0 })} />
          </div>
          <Textarea label={t('description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} />
          <BusinessAttributesFields entity="product" value={businessAttributes} onChange={setBusinessAttributes} /></>}
          {supportsComposition && editing && editSection === 'components' && <div data-testid="product-operational-composition" className="rounded-xl border border-brand-200 dark:border-brand-800/50 bg-brand-50/40 dark:bg-brand-900/10 p-4 space-y-4"><div><h3 className="font-semibold text-ui-text">{lang === 'ar' ? 'مكونات التشغيل الفعلية' : 'Operational composition'}</h3><p className="mt-1 text-xs text-ui-subtle">{lang === 'ar' ? 'هذه هي المكونات التشغيلية التي يعتمد عليها خصم الخامات عند إرسال الطلب للمطبخ.' : 'These are the operational components used for raw-material deduction when the order is sent to the kitchen.'}</p></div><div className="rounded-lg border border-brand-200 bg-ui-surface px-4 py-3 dark:border-brand-800/50"><div className="flex items-center justify-between gap-3"><div><p className="text-xs font-medium text-ui-subtle">{lang === 'ar' ? 'التكلفة الحية المحسوبة' : 'Live calculated cost'}</p><p className="text-[11px] text-ui-subtle">{lang === 'ar' ? 'الخامات المباشرة + الوحدات المجمعة بجميع مستوياتها' : 'Direct raw materials + linked component groups at every level'}</p></div><p className="text-lg font-black text-brand-600 dark:text-brand-400">{formatFinancialCurrency(liveProductCosts[editing.id] ?? liveCompositionCost ?? form.cost_price, currency, lang)}</p></div></div><div className="grid grid-cols-1 lg:grid-cols-2 gap-4"><div className="rounded-lg border border-ui-border bg-ui-surface p-3"><div className="flex items-center justify-between mb-2"><div><h4 className="text-sm font-semibold text-ui-text">{lang === 'ar' ? 'الخامات المباشرة' : 'Direct raw materials'}</h4><p className="text-[11px] text-ui-subtle">{can('recipes.manage') ? (lang === 'ar' ? 'تُخصم مع إرسال الطلب للمطبخ.' : 'Consumed when the order is sent to the kitchen.') : (lang === 'ar' ? 'عرض فقط — يلزم صلاحية إدارة الخامات المباشرة للتعديل.' : 'Read only — permission is required to edit direct raw materials.')}</p></div><span className="text-xs text-ui-subtle">{recipeIngredients.length}</span></div>{recipeIngredients.length === 0 ? <p className="text-sm text-ui-subtle">{lang === 'ar' ? 'لا توجد خامات مباشرة مرتبطة بالمنتج.' : 'No direct raw materials are linked to this product.'}</p> : <div className="space-y-2">{recipeIngredients.map((row, index) => <div key={row.raw_material_id} className="grid items-end gap-2 rounded-md bg-ui-page-alt px-3 py-2 sm:grid-cols-[1fr_120px_100px_auto]"><span className="self-center text-sm font-medium text-ui-text">{row.raw_material?.name || rawMaterialOptions.find((material) => material.id === row.raw_material_id)?.name || row.raw_material_id}</span>{can('recipes.manage') ? <><Input label={lang === 'ar' ? 'الكمية/وحدة بيع' : 'Qty / sale unit'} type="number" min={0.0001} step={0.0001} value={row.quantity / positiveRecipeYield(recipeYield) || ''} onChange={(e) => updateDirectRawIngredient(index, { quantity: (parseFloat(e.target.value) || 0) * positiveRecipeYield(recipeYield) })} /><Input label={lang === 'ar' ? 'هالك %' : 'Waste %'} type="number" min={0} step={0.01} value={row.wastage_percent || ''} onChange={(e) => updateDirectRawIngredient(index, { wastage_percent: parseFloat(e.target.value) || 0 })} /><button type="button" onClick={() => removeDirectRawIngredient(index)} className="mb-0.5 p-2 rounded-md text-ui-danger hover:bg-ui-danger-soft" title={t('delete')}><Trash2 className="w-4 h-4" /></button></> : <span className="text-xs font-semibold text-ui-muted sm:col-span-3">{formatNumber(row.quantity / positiveRecipeYield(recipeYield))} / {lang === 'ar' ? 'وحدة بيع' : 'sale unit'}</span>}</div>)}</div>}{can('recipes.manage') && <div className="mt-3 grid items-end gap-2 sm:grid-cols-[1fr_120px_100px_auto]"><Select label={lang === 'ar' ? 'إضافة خامة' : 'Add raw material'} value={rawMaterialSel} onChange={(e) => setRawMaterialSel(e.target.value)}><option value="">{lang === 'ar' ? 'اختر خامة' : 'Choose raw material'}</option>{availableRawMaterialsToAdd.map((material) => <option key={material.id} value={material.id}>{material.name}</option>)}</Select><Input label={lang === 'ar' ? 'الكمية' : 'Quantity'} type="number" min={0.0001} step={0.0001} value={rawMaterialQty || ''} onChange={(e) => setRawMaterialQty(parseFloat(e.target.value) || 0)} /><Input label={lang === 'ar' ? 'هالك %' : 'Waste %'} type="number" min={0} step={0.01} value={rawMaterialWaste || ''} onChange={(e) => setRawMaterialWaste(parseFloat(e.target.value) || 0)} /><Button type="button" size="sm" onClick={addDirectRawIngredient} disabled={!rawMaterialSel}><Plus className="w-4 h-4" />{t('add')}</Button></div>}</div><div className="rounded-lg border border-ui-border bg-ui-surface p-3"><div className="flex items-center justify-between mb-2"><h4 className="text-sm font-semibold text-ui-text">{lang === 'ar' ? 'مجموعات المكونات المرتبطة' : 'Linked component groups'}</h4><span className="text-xs text-ui-subtle">{linkedInventoryUnits.length}</span></div>{linkedInventoryUnits.length === 0 ? <p className="text-sm text-ui-subtle">{lang === 'ar' ? 'لا توجد مجموعات مكونات مرتبطة بالمنتج.' : 'No component groups are linked to this product.'}</p> : <div className="space-y-2">{linkedInventoryUnits.map((row, index) => { const liveUnit = linkedUnitLiveCosts[row.unit_id]; const expanded = expandedUnitRawMaterials.filter((item) => item.root_unit_id === row.unit_id); return <div key={row.unit_id} className="rounded-md bg-ui-page-alt px-3 py-2"><div className="flex items-end gap-2"><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-ui-text">{row.unit?.name || manufacturedInventoryUnits.find((unit) => unit.id === row.unit_id)?.name || row.unit_id}</p><p className="text-xs text-ui-subtle">{liveUnit ? `${lang === 'ar' ? 'تكلفة الوحدة' : 'Unit cost'}: ${formatCurrency(liveUnit.unit_cost, currency, lang)} · ${lang === 'ar' ? 'تكلفة السطر' : 'Line cost'}: ${formatCurrency(liveUnit.line_cost, currency, lang)}` : (lang === 'ar' ? 'مجموعة مكونات مرتبطة' : 'Linked component group')}</p></div><Input label={lang === 'ar' ? 'الكمية' : 'Quantity'} type="number" min={0.0001} step="0.0001" value={row.quantity || ''} onChange={(e) => updateLinkedInventoryUnitQty(index, parseFloat(e.target.value) || 0)} className="w-28" /><button type="button" onClick={() => removeLinkedInventoryUnit(index)} className="mb-0.5 p-2 rounded-md text-ui-danger hover:bg-ui-danger-soft" title={t('delete')}><Trash2 className="w-4 h-4" /></button></div>{expanded.length > 0 && <div className="mt-2 space-y-1 border-t border-ui-border pt-2">{expanded.map((item) => <div key={`${item.unit_id}:${item.raw_material_id}:${item.depth}`} className="flex items-center justify-between gap-2 text-[11px] text-ui-subtle"><span style={{ paddingInlineStart: `${Math.min(item.depth, 6) * 12}px` }}>{item.depth > 0 ? '↳ ' : ''}{item.unit_name} → {item.raw_material_name} × {formatNumber(item.effective_quantity)}</span><span className="shrink-0 font-semibold text-ui-muted">{formatCurrency(item.line_cost, currency, lang)}</span></div>)}</div>}</div>; })}</div>}<div className="mt-3 flex flex-wrap items-end gap-2"><div className="flex-1 min-w-[180px]"><Select label={lang === 'ar' ? 'إضافة مجموعة مكونات' : 'Add component group'} value={linkedUnitSel} onChange={(e) => setLinkedUnitSel(e.target.value)}><option value="">--</option>{availableManufacturedToAdd.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</Select></div><Input label={lang === 'ar' ? 'الكمية' : 'Quantity'} type="number" min={0.0001} step="0.0001" value={linkedUnitQty || ''} onChange={(e) => setLinkedUnitQty(parseFloat(e.target.value) || 0)} className="w-28" /><Button type="button" size="sm" onClick={addLinkedInventoryUnit} disabled={!linkedUnitSel}><Plus className="w-4 h-4" />{t('add')}</Button></div></div></div></div>}
          {supportsComposition && editSection === 'components' && (productComponents.length > 0 || (form.product_type === 'manufactured' && recipeIngredients.length === 0 && linkedInventoryUnits.length === 0)) && <div className="rounded-xl border border-purple-200 dark:border-purple-800/50 bg-purple-50/40 dark:bg-purple-900/10 p-4 space-y-3"><div className="flex items-center justify-between"><h3 className="font-semibold text-ui-muted">{t('components')}</h3></div>{productComponents.length === 0 && <p className="text-sm text-ui-subtle dark:text-ui-subtle">{t('selectComponent')}</p>}<div className="space-y-2">{productComponents.map((c, i) => { const info = stockComponents.find((s) => s.product_id === c.component_product_id); return <div key={i} className="flex items-center gap-2 p-2 rounded-lg bg-ui-surface border border-ui-border"><div className="flex-1 min-w-0"><p className="text-sm font-medium text-ui-text truncate">{info?.name || c.component_product_id}</p><p className="text-xs text-ui-subtle">{t('availableStock')}: {formatNumber(info?.total || 0)}</p></div><Input label={t('usageQuantityPerUnit')} type="number" min={1} step="0.01" value={c.quantity || ''} onChange={(e) => updateComponentQty(i, parseFloat(e.target.value) || 1)} className="w-32" /><button onClick={() => removeComponentRow(i)} className="p-2 rounded-md text-ui-danger hover:bg-ui-danger-soft"><Trash2 className="w-4 h-4" /></button></div>; })}</div>{stockComponents.length > 0 ? <div className="flex flex-wrap items-end gap-2"><div className="flex-1 min-w-[200px]"><Select label={t('addComponent')} value={componentSel} onChange={(e) => setComponentSel(e.target.value)}><option value="">--</option>{availableToAdd.map((s) => <option key={s.product_id} value={s.product_id}>{s.name} ({formatNumber(s.total)})</option>)}</Select></div><Input label={t('usageQuantityPerUnit')} type="number" min={1} step="0.01" value={componentQty || ''} onChange={(e) => setComponentQty(parseFloat(e.target.value) || 1)} className="w-32" /><Button size="sm" onClick={addComponentRow}><Plus className="w-4 h-4" /> {t('addComponent')}</Button></div> : <p className="text-sm text-ui-warning">{t('noAvailableComponents')}</p>}</div>}
          {editSection === 'units' && <div><div className="flex items-center justify-between mb-2"><div><h3 className="font-semibold text-ui-muted">{lang === 'ar' ? 'وحدات البيع' : 'Sales units'}</h3><p className="text-xs text-ui-subtle mt-0.5">{lang === 'ar' ? 'قطعة / كرتونة / عبوة — منفصلة عن مجموعات المكونات أعلاه.' : 'Piece / carton / pack — separate from component groups above.'}</p></div><Button size="sm" variant="outline" onClick={addUnit}><Plus className="w-4 h-4" /> {t('add')}</Button></div><div className="space-y-2">{units.map((u, i) => <div key={i} className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end p-2 rounded-lg bg-ui-page-alt"><div><label className="text-xs text-ui-subtle">{t('unitName')}</label><select value={u.unit_name} onChange={(e) => updateUnit(i, 'unit_name', e.target.value)} className="w-full rounded-md border border-ui-border bg-ui-surface px-2 py-1.5 text-sm">{UNIT_NAMES.map(n => <option key={n} value={n}>{n}</option>)}</select></div><Input label={t('conversionFactor')} type="number" step="0.0001" value={u.conversion_factor || ''} onChange={(e) => updateUnit(i, 'conversion_factor', parseFloat(e.target.value) || 1)} /><Input label={t('salePrice')} type="number" step="0.01" value={u.sale_price || ''} onChange={(e) => updateUnit(i, 'sale_price', parseFloat(e.target.value) || 0)} /><Input label={t('costPrice')} type="number" step="0.01" value={u.cost_price || ''} onChange={(e) => updateUnit(i, 'cost_price', parseFloat(e.target.value) || 0)} /><Input label={t('barcode')} value={u.barcode || ''} onChange={(e) => updateUnit(i, 'barcode', e.target.value)} /><button onClick={() => removeUnit(i)} className="p-2 rounded-md text-ui-danger hover:bg-ui-danger-soft"><Trash2 className="w-4 h-4" /></button></div>)}</div></div>}
          <div className="flex justify-end gap-2 pt-2"><Button variant="secondary" onClick={closeProductEditor} disabled={saving}>{t('cancel')}</Button><Button onClick={()=>void save()} disabled={saving}>{t('save')}</Button></div>
        </div>
      </Modal>
      <Modal open={catalogToolsOpen} onClose={() => setCatalogToolsOpen(false)} title={lang === 'ar' ? 'أدوات الأصناف' : 'Catalog tools'} size="sm" manageFocus><div className="grid gap-2">
        {can('products.import') && <>
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={handleImport} data-testid="products-import" />
          <Button variant="outline" onClick={() => fileRef.current?.click()} data-testid="products-import-button"><Upload className="w-4 h-4" /> {t('importExcel')}</Button>
        </>}
        {can('products.import') && can('products.create') && <Button
          variant="outline"
          disabled={!branchFilter}
          title={!branchFilter ? (lang === 'ar' ? 'اختر الفرع أولًا' : 'Choose a branch first') : undefined}
          onClick={() => { setCatalogToolsOpen(false); setBarcodeImportBranch(branchFilter); }}
        ><BarcodeIcon className="w-4 h-4" /> {lang === 'ar' ? 'استيراد أصناف بالباركود' : 'Import products by barcode'}</Button>}
        {can('products.view')&&can('products.import')&&can('products.create')&&<Button variant="outline" disabled={!branchFilter}
          onClick={()=>{if(branchFilter){setCatalogToolsOpen(false);setImageImportBranch(branchFilter);}}}>
          {lang==='ar'?'استيراد قائمة أصناف من صورة':'Import product list from image'}
        </Button>}
        {can('products.export') && <Button variant="outline" onClick={handleExport} data-testid="products-export"><Download className="w-4 h-4" /> {t('exportExcel')}</Button>}
        {productToolItems.map((item) => <button key={item.route} type="button" onClick={() => { setCatalogToolsOpen(false); navigate(item.route); }} className="flex min-h-11 items-center justify-between rounded-xl border border-ui-border bg-ui-surface px-4 text-sm font-bold text-ui-text transition hover:bg-ui-page-alt"><span>{lang === 'ar' ? item.ar : item.en}</span><span className="text-ui-subtle">›</span></button>)}</div></Modal>
      {manualBatchBranch&&<ManualProductBatchDialog key={manualBatchBranch} branchId={manualBatchBranch}
        branchName={branchLabel(manualBatchBranch)} categories={categories.filter(c=>c.branch_id===manualBatchBranch)}
        isScopeAllowed={()=>manualBatchScope.current.actorId===manualBatchIntent?.actorId&&manualBatchScope.current.branchId===manualBatchBranch&&imageImportScope.current.branchId===manualBatchBranch&&imageImportScope.current.allowed}
        onClose={()=>setManualBatchIntent(null)} onSaved={()=>{reloadProducts();void invalidatePosCatalogCache(manualBatchBranch);}}/>}
      {imageImportBranch&&<CatalogImageImportDialog key={imageImportBranch} branchId={imageImportBranch}
        branchName={branchLabel(imageImportBranch)} categories={categories.filter(c=>c.branch_id===imageImportBranch)}
        isScopeAllowed={()=>imageImportScope.current.branchId===imageImportBranch&&imageImportScope.current.allowed}
        onClose={()=>setImageImportBranch(null)} onSaved={()=>{reloadProducts();void invalidatePosCatalogCache(imageImportBranch);}}/>}
      {barcodeImportBranch && can('products.import') && can('products.create') && <BarcodeProductImportDialog
        branchId={barcodeImportBranch}
        branchName={branchLabel(barcodeImportBranch)}
        categories={categories.filter((category) => category.branch_id === barcodeImportBranch)}
        onClose={() => setBarcodeImportBranch(null)}
        onSaved={() => {
          reloadProducts();
          void invalidatePosCatalogCache(barcodeImportBranch);
        }}
      />}
      <Modal open={!!codePreview} onClose={closeCodePreview} title={t(codePreview?.kind === 'qr' ? 'generateQR' : 'barcode')} size="sm" manageFocus
        closeLabel={lang === 'ar' ? 'إغلاق' : 'Close'}>
        {codePreview && <div className="flex flex-col items-center gap-4">
          {codePreview.kind === 'barcode' && <>
            <p className="font-medium text-ui-text">{codePreview.product.name}</p>
            <canvas ref={barcodeCanvasRef} hidden={codeStatus !== 'ready'} className="rounded-lg bg-ui-surface p-2" />
          </>}
          {codePreview.kind === 'qr' && codeStatus === 'ready' && <img src={qrDataUrl} alt="QR Code" className="h-48 w-48 rounded-lg" />}
          {codeStatus === 'loading' && <p role="status" className="text-sm text-ui-muted">{lang === 'ar' ? 'جاري تجهيز الرمز…' : 'Preparing code…'}</p>}
          {codeStatus === 'error' && <p role="alert" className="text-sm text-ui-danger">{lang === 'ar' ? 'تعذّر تجهيز الرمز. اقفل النافذة وحاول تاني.' : 'Could not prepare the code. Close this window and try again.'}</p>}
          {codeStatus === 'ready' && can('products.print') && <Button variant="outline" onClick={() => window.print()}>
            {codePreview.kind === 'barcode' ? <BarcodeIcon className="h-4 w-4" /> : <QrCode className="h-4 w-4" />} {t('print')}
          </Button>}
        </div>}
      </Modal>
      <ProductImageAdjustModal
        open={imageAdjustOpen}
        src={form.image_url}
        name={form.name}
        category={categories.find((item) => item.id === form.category_id)?.name}
        initial={{ x: form.image_position_x, y: form.image_position_y, zoom: form.image_zoom }}
        isAr={lang === 'ar'}
        onClose={() => setImageAdjustOpen(false)}
        onSave={(view: ProductImageView) => {
          setForm((current) => ({ ...current, image_position_x: view.x, image_position_y: view.y, image_zoom: view.zoom }));
          setImageAdjustOpen(false);
        }}
      />
      <ConfirmDialog open={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={remove} title={t('delete')} message={t('confirmDelete')} confirmLabel={t('delete')} cancelLabel={t('cancel')} />
    </DesignSurface>
  );
}
