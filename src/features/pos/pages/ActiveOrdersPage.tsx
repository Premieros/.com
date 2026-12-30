import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, Users, UtensilsCrossed, Clock,
  XCircle, RefreshCw, Banknote, Activity, Pause,
  Truck, ShoppingBag, ImagePlus,
} from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/context/AuthContext';
import { useSettings } from '@/context/SettingsContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { DesignSurface, DesignPageHeader } from '@/components/design/DesignSurface';
import { DesignPanel } from '@/components/design/DesignPanel';
import { StatCard } from '@/components/PageHeader';
import { Button } from '@/components/Button';
import { Modal } from '@/components/Modal';
import { formatCurrency, formatDateTime } from '@/lib/format';
import type { DiningArea, DiningTable, FloorDrawingElement, Order, OrderType, RpcResult } from '@/lib/types';
import { useActiveOrders } from '../hooks/useActiveOrders';
import { useScopedDiningAreas } from '../hooks/useScopedDiningAreas';
import { QrManagement } from '@/features/qr/QrManagement';
import { TableFloorPlan } from '../components/floor/TableFloorPlan';
import { DiningMap } from '../components/floor/DiningMap';
import { DiningDrawingEditor } from '../components/floor/DiningDrawingEditor';
import { prepareFloorPhoto } from '../utils/floorPhoto';
import { diningMapPositions, normalizeTableLayout } from '../utils/diningMapLayout';
import { STATUS_STYLES } from '../utils/orderTypes';
import { orderTypeLabel } from '../utils/format';
import { filterOrdersByType, filterOrdersByStatus } from '../utils/orderFilters';

interface FilterState {
  filter?: '' | 'held' | 'delivery' | 'takeaway' | null;
}

interface CashierOption {
  id: string;
  full_name: string | null;
  email: string | null;
}

export function ActiveOrdersPage() {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const { user, session } = useAuth();
  const { effectiveSettings } = useSettings();
  const branchFilter = useBranchFilter();
  const can = useCan();
  const { show } = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const [products, setProducts] = useState<{ id: string; name: string; name_en: string | null }[]>([]);
  const [cashiers, setCashiers] = useState<CashierOption[]>([]);
  const [orderTypeFilter, setOrderTypeFilter] = useState<OrderType | ''>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'held'>('all');
  const [generalBusy, setBusy] = useState(false);

  const [tableTarget, setTableTarget] = useState<DiningTable | null>(null);
  const [editTarget, setEditTarget] = useState<DiningTable | null>(null);
  const [areaModal, setAreaModal] = useState(false);
  const [drawingArea, setDrawingArea] = useState<DiningArea | null>(null);
  const [drawingSaving, setDrawingSaving] = useState(false);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [areaSaving, setAreaSaving] = useState(false);
  const [areaTarget, setAreaTarget] = useState<DiningArea | null>(null);
  const [tableModal, setTableModal] = useState(false);
  const [tableModalBranch, setTableModalBranch] = useState('');
  const [tableSaving, setTableSaving] = useState(false);
  const [mainAreaCountModal, setMainAreaCountModal] = useState(false);
  const [mainAreaCount, setMainAreaCount] = useState(50);
  const [mainAreaCountSaving, setMainAreaCountSaving] = useState(false);

  const [areaName, setAreaName] = useState('');
  const [newAreaTableCount, setNewAreaTableCount] = useState('0');
  const [tableForm, setTableForm] = useState({
    name: '', capacity: 4, area_id: '', shape: 'rect', x: 0, y: 0, w: 120, h: 80,
  });

  const effectiveBranch = branchFilter || user?.branch_id || '';
  const floorActor = session?.user.id && session.user.id !== user?.id ? null : user?.id;
  const { areas, setAreas, loading: areasLoading, error: areaReadError, refresh: refreshDiningAreas, scope: areaScope, isCurrentScope: isCurrentAreaScope } = useScopedDiningAreas(floorActor, effectiveBranch);
  const areasError = areaReadError ? userFacingErrorMessage(areaReadError, isAr ? 'ar' : 'en') : '';
  const currency = effectiveSettings(effectiveBranch)?.currency || 'EGP';
  const activeAreaBranchRef = useRef(effectiveBranch);
  activeAreaBranchRef.current = effectiveBranch;
  const canManage = can('floor_plan.manage');
  const areasReady = !!areaScope && !areasLoading && !areasError;
  const currentAreaAccess = useRef({ canManage, areasReady });
  currentAreaAccess.current = { canManage, areasReady };
  const editorScope = useRef<typeof areaScope>(null);
  const [areaDeletePending, setAreaDeletePending] = useState<{ scope: NonNullable<typeof areaScope> } | null>(null);
  const areaDeleteRef = useRef<typeof areaDeletePending>(null);
  const busy = generalBusy || !!(areaDeletePending && areaDeletePending.scope === areaScope);
  const beginAreaDelete = () => {
    if (!areaScope || !isCurrentAreaScope() || !currentAreaAccess.current.canManage || !currentAreaAccess.current.areasReady || generalBusy || areaDeleteRef.current) return null;
    const operation = { scope: areaScope };
    areaDeleteRef.current = operation;
    setAreaDeletePending(operation);
    return operation;
  };
  const deletionCurrent = (operation: NonNullable<typeof areaDeletePending>) =>
    areaDeleteRef.current === operation && isCurrentAreaScope() && currentAreaAccess.current.canManage;
  const finishAreaDelete = (operation: NonNullable<typeof areaDeletePending>) => {
    if (areaDeleteRef.current !== operation) return;
    areaDeleteRef.current = null;
    setAreaDeletePending(previous => previous === operation ? null : previous);
  };
  const areaEditorCurrent = () => !!areaScope && editorScope.current === areaScope && isCurrentAreaScope() && currentAreaAccess.current.canManage && currentAreaAccess.current.areasReady;
  // Area editors must not survive a change of account or active branch.
  // Retire them before the next paint and reject any retained save callback.
  useLayoutEffect(() => {
    editorScope.current = null;
    areaDeleteRef.current = null; setAreaDeletePending(null);
    setAreaModal(false); setAreaTarget(null); setAreaName(''); setNewAreaTableCount('0');
    setDrawingArea(null); setAreaSaving(false); setDrawingSaving(false); setPhotoSaving(false);
    setTableModal(false); setEditTarget(null); setTableModalBranch(''); setTableSaving(false);
    setMainAreaCountModal(false); setMainAreaCountSaving(false);
    setTableTarget(null);
  }, [areaScope, canManage]);
  const canCreateOrder = can('pos.order.create');
  const canPayOrder = can('pos.payment.take');
  const canCancelOrder = can('pos.cancel_order');
  const canReassignCashier = can('pos.order.transfer');
  const editedArea = areas.find(area => area.id === tableForm.area_id);
  const editTargetIsDefault = !!editTarget && areas.some((area) => area.id === editTarget.area_id && area.is_default);

  const { orders, tables, counts, ordersByTable, itemsByOrder, loading, error, refresh } = useActiveOrders(effectiveBranch);

  const loadAreas = useCallback(() => refreshDiningAreas('sort_order'), [refreshDiningAreas]);

  useEffect(() => {
    let cancelled = false;
    if (!effectiveBranch) {
      setProducts([]);
      return () => { cancelled = true; };
    }
    supabase.from('products')
      .select('id, name, name_en')
      .eq('is_active', true)
      .eq('branch_id', effectiveBranch)
      .then(({ data }) => {
        if (!cancelled) setProducts((data as { id: string; name: string; name_en: string | null }[]) || []);
      });
    return () => { cancelled = true; };
  }, [effectiveBranch]);

  useEffect(() => {
    let cancelled = false;
    const sourceOrder = orders[0];
    if (!effectiveBranch || !canReassignCashier || !sourceOrder) {
      setCashiers([]);
      return () => { cancelled = true; };
    }
    api.pos.listOrderTransferTargets({ p_order_id: sourceOrder.id })
      .then(({ data, error: targetsError }) => {
        if (cancelled) return;
        if (targetsError) {
          setCashiers([]);
          return;
        }
        const targets = (Array.isArray(data) ? data : []) as Array<{ user_id: string; display_name: string }>;
        setCashiers(targets.map((target) => ({
          id: target.user_id,
          full_name: target.display_name,
          email: null,
        })));
      });
    return () => { cancelled = true; };
  }, [effectiveBranch, canReassignCashier, orders]);

  useEffect(() => { void loadAreas(); }, [loadAreas]);

  useEffect(() => {
    const st = (location.state || {}) as FilterState;
    const filter = st.filter;
    if (filter === 'delivery' || filter === 'takeaway') setOrderTypeFilter(filter);
    if (filter === 'held') setStatusFilter('held');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const productName = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of products) map[p.id] = isAr ? p.name : (p.name_en || p.name);
    return map;
  }, [products, isAr]);

  const cashierName = (order: Order) => order.cashier?.full_name || order.cashier?.email || (isAr ? 'غير محدد' : 'Unassigned');

  const assignCashier = async (order: Order, cashierId: string) => {
    if (!cashierId || cashierId === order.cashier_id) return;
    setBusy(true);
    const { data, error: updateError } = await api.floorPlan.transferOrderOperator({
      p_order_id: order.id,
      p_target_user_id: cashierId,
    });
    if (updateError) {
      show(userFacingErrorMessage(updateError, isAr ? 'ar' : 'en'), 'error');
    } else if (!data?.success) {
      show(userFacingErrorMessage(data, isAr ? 'ar' : 'en'), 'error');
    } else {
      show(isAr ? 'تم تغيير مستخدم الطلب' : 'Order user reassigned', 'success');
    }
    setBusy(false);
  };

  const goToPos = (opts: { orderId?: string; tableId?: string; orderType?: OrderType; branchId?: string; pay?: boolean }) => {
    if (opts.orderId) {
      navigate(`/pos/${opts.orderId}`, { state: { branchId: opts.branchId || effectiveBranch, ...(opts.pay ? { pay: 1 } : {}) } });
    } else {
      navigate('/pos', { state: { tableId: opts.tableId || null, orderType: opts.orderType || 'dine_in', branchId: opts.branchId || effectiveBranch } });
    }
  };

  const startOrder = (table: DiningTable) => goToPos({ tableId: table.id, orderType: 'dine_in', branchId: table.branch_id });
  const resumeOrder = (order: Order, pay = false) => goToPos({ orderId: order.id, orderType: order.order_type, branchId: order.branch_id, pay });

  const setStatus = async (tableId: string, status: string) => {
    setBusy(true);
    const { data, error } = await api.floorPlan.setTableStatus({ p_table_id: tableId, p_status: status });
    if (error) { show(userFacingErrorMessage(error, isAr ? 'ar' : 'en'), 'error'); }
    else if (!(data as RpcResult | null)?.success) {
      const r = data as RpcResult | null;
      show(userFacingErrorMessage(r ?? t('error'), isAr ? 'ar' : 'en'), 'error');
    } else {
      show(t('saveSuccess'), 'success');
    }
    setBusy(false);
  };

  const setOrderStatus = async (order: Order, status: 'open' | 'held' | 'completed' | 'cancelled') => {
    setBusy(true);
    const { data, error } = await api.floorPlan.setOrderStatus({ p_order_id: order.id, p_status: status });
    if (error) { show(userFacingErrorMessage(error, isAr ? 'ar' : 'en'), 'error'); }
    else if (!(data as RpcResult | null)?.success) {
      const r = data as RpcResult | null;
      show(userFacingErrorMessage(r ?? t('error'), isAr ? 'ar' : 'en'), 'error');
    } else {
      show(status === 'cancelled' ? t('cancelOrder') : t('saveSuccess'), 'success');
    }
    setBusy(false);
  };

  const openCreateArea = () => {
    if (!canManage || !areasReady || !isCurrentAreaScope()) return;
    editorScope.current = areaScope;
    setAreaTarget(null);
    setAreaName('');
    setNewAreaTableCount('0');
    setAreaModal(true);
  };

  const saveDrawing = async (elements: FloorDrawingElement[]) => {
    if (!drawingArea || drawingSaving || !areaEditorCurrent() || drawingArea.branch_id !== effectiveBranch) return;
    setDrawingSaving(true);
    try {
      const result = await api.floorPlan.saveDrawing({
        p_area_id: drawingArea.id,
        p_revision: drawingArea.floor_drawing_revision ?? 0,
        p_elements: elements,
      });
      if (!isCurrentAreaScope() || editorScope.current !== areaScope || !currentAreaAccess.current.canManage) return;
      if (result.error || !result.data?.success || typeof result.data.revision !== 'number') {
        const message = result.data?.error === 'FLOOR_DRAWING_CHANGED'
          ? (isAr ? 'الصالة اتعدّلت أثناء الرسم. افتح الرسم من جديد لمراجعة آخر نسخة.' : 'The drawing changed while you were editing. Reopen it to review the latest version.')
          : result.data?.error === 'INVALID_FLOOR_DRAWING'
            ? (isAr ? 'راجع حجم الرسم والتسميات ثم احفظ مرة أخرى.' : 'Check the drawing size and labels, then save again.')
            : userFacingErrorMessage(result.error ?? result.data ?? t('error'), isAr ? 'ar' : 'en');
        show(message, 'error');
        if (result.data?.error === 'FLOOR_DRAWING_CHANGED') void loadAreas();
        return;
      }
      const revision = result.data.revision;
      setAreas(previous => previous.map(area =>
        area.id === drawingArea.id ? { ...area, floor_drawing: elements, floor_drawing_revision: revision } : area,
      ));
      setDrawingArea(null);
      show(isAr ? 'تم حفظ رسم الصالة.' : 'Dining area drawing saved.', 'success');
    } finally {
      if (isCurrentAreaScope() && editorScope.current === areaScope) setDrawingSaving(false);
    }
  };

  const saveRoomPhoto = async (file: File | null) => {
    if (!drawingArea || photoSaving || !areaEditorCurrent() || drawingArea.branch_id !== effectiveBranch) return;
    setPhotoSaving(true);
    try {
      const prepared = file ? await prepareFloorPhoto(file) : null;
      if (!areaEditorCurrent()) return;
      const { data, error } = await api.floorPlan.setBackground({
        p_area_id: drawingArea.id,
        p_expected_revision: drawingArea.floor_background?.revision ?? null,
        p_image: prepared?.image ?? null,
        p_width: prepared?.width ?? null,
        p_height: prepared?.height ?? null,
      });
      if (!isCurrentAreaScope() || editorScope.current !== areaScope || !currentAreaAccess.current.canManage) return;
      if (error || !data?.success) {
        show(data?.error === 'FLOOR_BACKGROUND_CHANGED'
          ? (isAr ? 'تغيّرت الخلفية. اقفل محرر الصالة وافتحه من جديد لتحديثها.' : 'The background changed. Reopen the editor to load its latest version.')
          : userFacingErrorMessage(error ?? data ?? t('error'), isAr ? 'ar' : 'en'), 'error');
        if (data?.error === 'FLOOR_BACKGROUND_CHANGED') void loadAreas();
        return;
      }
      const background = data.background ?? null;
      setAreas(previous => previous.map(area => area.id === drawingArea.id ? { ...area, floor_background: background } : area));
      setDrawingArea(previous => previous?.id === drawingArea.id ? { ...previous, floor_background: background } : previous);
      show(isAr ? (file ? 'تم حفظ خلفية الصالة.' : 'تمت إزالة الخلفية.') : (file ? 'Room background saved.' : 'Background removed.'), 'success');
    } catch {
      if (!isCurrentAreaScope() || editorScope.current !== areaScope) return;
      show(isAr ? 'اختر صورة JPG أو PNG أو WebP بحجم لا يتجاوز ١٢ ميجابايت.' : 'Choose a JPG, PNG or WebP image up to 12 MB.', 'error');
    } finally {
      if (isCurrentAreaScope() && editorScope.current === areaScope) setPhotoSaving(false);
    }
  };

  const openRenameArea = (area: DiningArea) => {
    if (!canManage || !areasReady || !isCurrentAreaScope() || area.branch_id !== effectiveBranch || area.is_default) return;
    editorScope.current = areaScope;
    setAreaTarget(area);
    setAreaName(area.name);
    setAreaModal(true);
  };

  const saveArea = async () => {
    if (!areaEditorCurrent() || (areaTarget && areaTarget.branch_id !== effectiveBranch)) return;
    const name = areaName.trim();
    if (!effectiveBranch) {
      show(isAr ? 'اختر الفرع أولًا.' : 'Select a branch first.', 'error');
      return;
    }
    if (!name || name.length > 100) {
      show(isAr ? 'اسم المنطقة مطلوب ويجب ألا يزيد عن 100 حرف.' : 'Area name is required (maximum 100 characters).', 'error');
      return;
    }
    if (areas.some((area) => area.id !== areaTarget?.id && area.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      show(isAr ? 'توجد منطقة بنفس الاسم في هذا الفرع.' : 'An area with this name already exists in this branch.', 'error');
      return;
    }
    const count = Number(newAreaTableCount);
    if (!areaTarget && (newAreaTableCount.trim() === '' || !Number.isInteger(count) || count < 0 || count > 100)) {
      show(isAr ? 'أدخل عدد طاولات صحيحًا من 0 إلى 100.' : 'Enter a whole table count from 0 to 100.', 'error');
      return;
    }
    if (areaSaving) return;
    setAreaSaving(true);
    try {
      const { data, error: saveError } = areaTarget
        ? await api.floorPlan.renameArea({ p_area_id: areaTarget.id, p_name: name })
        : await api.floorPlan.createAreaWithTables({ p_branch_id: effectiveBranch, p_name: name, p_table_count: count });
      if (!isCurrentAreaScope() || editorScope.current !== areaScope) return;
      if (saveError) {
        show(userFacingErrorMessage(saveError, isAr ? 'ar' : 'en'), 'error');
        return;
      }
      const result = data as RpcResult | null;
      if (!result?.success) {
        const message = result?.error === 'AREA_NAME_EXISTS'
          ? (isAr ? 'توجد منطقة بنفس الاسم في هذا الفرع.' : 'An area with this name already exists in this branch.')
          : result?.error === 'DEFAULT_AREA_FIXED'
            ? (isAr ? 'المنطقة الأساسية محمية ولا يمكن تعديل اسمها.' : 'The Main Area name is protected.')
            : userFacingErrorMessage(result ?? t('error'), isAr ? 'ar' : 'en');
        show(message, 'error');
        return;
      }
      show(isAr ? (areaTarget ? 'تم تحديث اسم المنطقة.' : `تم إنشاء المنطقة مع ${count} طاولة.`) : (areaTarget ? 'Area renamed.' : `Area created with ${count} tables.`), 'success');
      setAreaModal(false);
      setAreaTarget(null);
      setAreaName('');
      await loadAreas();
    } finally {
      if (isCurrentAreaScope() && editorScope.current === areaScope) setAreaSaving(false);
    }
  };

  const currentAreaTables = (areaId: string) => tables.filter((table) =>
    table.branch_id === effectiveBranch && (table.area_id ?? '') === areaId,
  );

  const openAddTable = (areaId = '') => {
    if (!canManage || !areasReady || !isCurrentAreaScope()) return;
    editorScope.current = areaScope;
    const bottom = Math.max(-24, ...diningMapPositions(currentAreaTables(areaId)).map(({ layout }) => layout.y + layout.h));
    setTableForm({ name: '', capacity: 4, area_id: areaId, shape: 'rect', x: 0, y: Math.min(5000, bottom + 24), w: 120, h: 80 });
    setEditTarget(null);
    setTableModalBranch(effectiveBranch);
    setTableModal(true);
  };

  const openEditTable = (table: DiningTable) => {
    if (!canManage || !areasReady || !isCurrentAreaScope() || table.branch_id !== effectiveBranch) return;
    editorScope.current = areaScope;
    const displayed = diningMapPositions(currentAreaTables(table.area_id ?? '')).find(item => item.table.id === table.id);
    setTableForm({
      name: table.name, capacity: table.capacity, area_id: table.area_id ?? '', shape: table.shape || 'rect',
      ...normalizeTableLayout(displayed?.layout ?? table.layout),
    });
    setEditTarget(table);
    setTableModalBranch(effectiveBranch);
    setTableModal(true);
    setTableTarget(null);
  };

  const saveTable = async () => {
    if (!areaEditorCurrent() || tableModalBranch !== effectiveBranch || tableSaving) return;
    if (!tableForm.name.trim()) { show(t('required'), 'error'); return; }
    const layout = normalizeTableLayout(tableForm);
    const overlapsOrigin = diningMapPositions(currentAreaTables(tableForm.area_id).filter(table => table.id !== editTarget?.id))
      .some(item => item.layout.x === layout.x && item.layout.y === layout.y);
    if (overlapsOrigin) {
      show(isAr ? 'هذا الموقع مستخدم لطاولة أخرى. حرّك الطاولة قليلاً ثم احفظ.' : 'Another table uses this position. Move the table before saving.', 'error');
      return;
    }
    setTableSaving(true);
    try {
      const { data, error } = editTarget
        ? await api.floorPlan.updateTable({
            p_table_id: editTarget.id,
            p_name: tableForm.name.trim(),
            p_capacity: Number(tableForm.capacity) || 4,
            p_area_id: tableForm.area_id || null,
            p_shape: tableForm.shape,
            p_layout: { ...layout },
          })
        : await api.floorPlan.addTable({
            p_branch_id: effectiveBranch,
            p_name: tableForm.name.trim(),
            p_capacity: Number(tableForm.capacity) || 4,
            p_area_id: tableForm.area_id || null,
            p_shape: tableForm.shape,
            p_layout: { ...layout },
          });
      if (!isCurrentAreaScope() || editorScope.current !== areaScope) return;
      if (error) { show(userFacingErrorMessage(error, isAr ? 'ar' : 'en'), 'error'); return; }
      const result = data as RpcResult | null;
      if (!result?.success) {
        const code = result?.error || t('error');
        const message = code === 'DEFAULT_AREA_FIXED_50'
          ? (isAr ? 'لا يمكن إضافة طاولة مخصصة داخل المنطقة الأساسية. استخدم زر تعديل العدد لتغيير عدد طاولاتها.' : 'Custom tables cannot be added to Main Area. Use Edit count to change its table count.')
          : code === 'DEFAULT_TABLE_IDENTITY_FIXED'
            ? (isAr ? 'اسم ومكان الطاولة الأساسية ثابتان.' : 'The default table name and area are fixed.')
            : userFacingErrorMessage(result ?? code, isAr ? 'ar' : 'en');
        show(message, 'error');
        return;
      }
      show(t('saveSuccess'), 'success');
      setTableModal(false);
      setEditTarget(null);
      void refresh();
    } finally {
      if (isCurrentAreaScope() && editorScope.current === areaScope) setTableSaving(false);
    }
  };

  const deleteTable = async (table: DiningTable) => {
    if (!canManage || !areasReady || !isCurrentAreaScope() || busy || table.branch_id !== effectiveBranch) return;
    if (!window.confirm(isAr ? `إزالة الطاولة "${table.name}" من خريطة الصالة مع حفظ سجلها؟` : `Remove "${table.name}" from the floor plan and keep its history?`)) return;
    const operation = beginAreaDelete();
    if (!operation) return;
    try {
      const { data, error } = await api.floorPlan.archiveTable({ p_table_id: table.id });
      if (!deletionCurrent(operation)) return;
      if (error || !data?.success) {
        const language = isAr ? 'ar' : 'en';
        const message = data?.error === 'FLOOR_TABLE_IN_USE'
          ? (isAr ? 'الطاولة مشغولة أو محجوزة أو عليها طلب مفتوح أو طلب QR معلّق. أنهِ الطلب أو الحجز أولًا.' : 'The table is occupied, reserved, or has an open order or pending QR request. Resolve it first.')
          : data?.error === 'DEFAULT_TABLE_COUNT_ONLY'
            ? (isAr ? 'استخدم «تعديل عدد الطاولات» لتغيير طاولات الصالة الأساسية.' : 'Use Edit table count to change the Main Area tables.')
            : userFacingErrorMessage(error ?? data ?? t('error'), language);
        show(message, 'error');
        return;
      }
      setTableTarget(null);
      show(isAr ? 'تمت إزالة الطاولة من الخريطة.' : 'Table removed from the map.', 'success');
      void refresh();
    } finally {
      finishAreaDelete(operation);
    }
  };

  const deleteArea = async (area: DiningArea) => {
    if (!canManage || !areasReady || !isCurrentAreaScope() || busy || area.is_default || area.branch_id !== effectiveBranch) return;
    const tableCount = tables.filter(table => table.area_id === area.id).length;
    const prompt = tableCount
      ? (isAr ? `حذف الصالة "${area.name}" ونقل ${tableCount} طاولة إلى «بلا صالة»؟ ستظل الطلبات وحسابات الطاولات كما هي.` : `Delete "${area.name}" and move its ${tableCount} tables to Unassigned? Their orders and bills will remain.`)
      : (isAr ? `حذف الصالة الفارغة "${area.name}"؟` : `Delete empty area "${area.name}"?`);
    if (!window.confirm(prompt)) return;

    const operation = beginAreaDelete();
    if (!operation) return;
    try {
      const { data, error } = await api.floorPlan.removeCustomArea({ p_area_id: area.id, p_keep_tables: tableCount > 0 });
      if (!deletionCurrent(operation)) return;
      if (error || !data?.success) {
        show(data?.error === 'AREA_HAS_TABLES'
          ? (isAr ? 'أُضيفت طاولات للصالة. حدّث الخريطة وراجع الحذف مرة أخرى.' : 'Tables were added to the area. Refresh the map and review the deletion again.')
          : userFacingErrorMessage(error ?? data ?? t('error'), isAr ? 'ar' : 'en'), 'error');
        return;
      }
      show(isAr ? 'تم حذف الصالة.' : 'Area deleted.', 'success');
      await Promise.all([loadAreas(), refresh()]);
    } finally {
      finishAreaDelete(operation);
    }
  };

  const openMainAreaCountEditor = (area: DiningArea, currentCount: number) => {
    if (!canManage || !areasReady || !isCurrentAreaScope() || area.branch_id !== effectiveBranch) return;
    editorScope.current = areaScope;
    setMainAreaCount(Math.max(1, currentCount || 1));
    setMainAreaCountModal(true);
  };

  const saveMainAreaCount = async () => {
    if (!areaEditorCurrent() || mainAreaCountSaving) return;
    const nextCount = Math.trunc(Number(mainAreaCount));
    if (!effectiveBranch || nextCount < 1 || nextCount > 50) {
      show(isAr ? 'عدد الطاولات يجب أن يكون من 1 إلى 50.' : 'Table count must be between 1 and 50.', 'error');
      return;
    }

    setMainAreaCountSaving(true);
    try {
      const { data, error } = await api.floorPlan.setMainAreaTableCount({
        p_branch_id: effectiveBranch,
        p_count: nextCount,
      });
      if (!isCurrentAreaScope() || editorScope.current !== areaScope) return;
      if (error) {
        show(userFacingErrorMessage(error, isAr ? 'ar' : 'en'), 'error');
        return;
      }
      const result = data as (RpcResult & { main_area_table_count?: number }) | null;
      if (!result?.success) {
        const message = result?.error === 'MAIN_AREA_TABLE_LIMIT_BUSY'
          ? (isAr
            ? 'لا يمكن تقليل العدد لأن هناك طاولة أعلى من العدد المطلوب مشغولة أو عليها طلب مفتوح.'
            : 'Cannot reduce the count because a table above the requested limit is occupied or has an open order.')
          : userFacingErrorMessage(result ?? t('error'), isAr ? 'ar' : 'en');
        show(message, 'error');
        return;
      }
      show(isAr ? `تم ضبط المنطقة الأساسية على ${nextCount} طاولة.` : `Main Area set to ${nextCount} tables.`, 'success');
      setMainAreaCountModal(false);
    } finally {
      if (isCurrentAreaScope() && editorScope.current === areaScope) setMainAreaCountSaving(false);
    }
  };

  const orderItemsOf = (order: Order) => itemsByOrder[order.id] || [];

  const filteredOrders = useMemo(() => {
    let list = filterOrdersByType(orders, orderTypeFilter);
    list = filterOrdersByStatus(list, statusFilter);
    return list;
  }, [orders, orderTypeFilter, statusFilter]);

  const statCards = [
    { key: 'active', title: t('activeOrders'), value: String(counts.active), icon: <Activity className="w-6 h-6" />, color: 'brand' },
    { key: 'occupied', title: t('occupiedTables'), value: String(tables.filter((tb) => tb.status === 'occupied').length), icon: <UtensilsCrossed className="w-6 h-6" />, color: 'green' },
    { key: 'held', title: t('heldOrders'), value: String(counts.held), icon: <Pause className="w-6 h-6" />, color: 'amber' },
    { key: 'delivery', title: t('deliveryOrders'), value: String(counts.delivery), icon: <Truck className="w-6 h-6" />, color: 'blue' },
    { key: 'takeaway', title: t('takeawayOrders'), value: String(counts.takeaway), icon: <ShoppingBag className="w-6 h-6" />, color: 'purple' },
  ];

  const tableStatePending = loading || Boolean(error);
  const floorPlan = <fieldset disabled={tableStatePending} aria-busy={loading || areasLoading} className="min-w-0">
    {areasLoading && <p role="status" className="pb-2 text-sm text-ui-muted">{isAr ? 'جارٍ تحميل صالات الفرع…' : 'Loading branch dining areas…'}</p>}
    {((!tableStatePending && areasReady) || tables.length > 0) && <TableFloorPlan
      areas={areasReady ? areas : []}
      tables={tables}
      currency={currency}
      ordersByTable={ordersByTable}
      canManage={canManage && areasReady && !tableStatePending}
      onSelectTable={table => { if (!tableStatePending) setTableTarget(table); }}
      onAddArea={openCreateArea}
      onAddTable={openAddTable}
      onDesignArea={area => { if (canManage && areasReady && isCurrentAreaScope() && area.branch_id === effectiveBranch) { editorScope.current = areaScope; setDrawingArea(area); } }}
      onRenameArea={openRenameArea}
      onDeleteArea={deleteArea}
      onEditDefaultAreaCount={openMainAreaCountEditor}
    />}
  </fieldset>;

  return (
    <DesignSurface testId="active-orders-page" className="space-y-4 sm:space-y-6">
      <DesignPageHeader
        title={t('activeOrders')}
        subtitle={isAr ? 'مركز الطلبات النشطة والطاولات' : 'Active orders and table center'}
        actions={
          <>
            {canManage && (
              <>
                <Button variant="outline" onClick={openCreateArea} disabled={!areasReady}>
                  <Plus className="w-4 h-4" /> {t('addArea')}
                </Button>
                <Button onClick={() => openAddTable()} disabled={!areasReady}>
                  <Plus className="w-4 h-4" /> {t('addTable')}
                </Button>
              </>
            )}
            <Button variant="ghost" onClick={loadAreas} disabled={areasLoading}>
              <RefreshCw className="w-4 h-4" /> {isAr ? 'تحديث' : 'Refresh'}
            </Button>
          </>
        }
      />


      <div className="hidden gap-3 sm:grid sm:grid-cols-3 xl:grid-cols-5">
        {statCards.map((s) => (
          <StatCard key={s.key} title={s.title} value={s.value} icon={s.icon} color={s.color} compactOnMobile />
        ))}
      </div>
      <details className="rounded-xl border border-ui-border bg-ui-surface px-3 sm:hidden">
        <summary className="cursor-pointer py-2.5 text-sm font-semibold text-ui-text">
          {isAr ? 'ملخص الطلبات والطاولات' : 'Orders and tables summary'}
        </summary>
        <dl className="grid grid-cols-2 gap-2 pb-3">
          {statCards.map(({ key, title, value }) => (
            <div key={key} className="rounded-lg bg-ui-page-alt p-2">
              <dt className="text-xs text-ui-muted">{title}</dt>
              <dd className="text-sm font-semibold tabular-nums text-ui-text">{value}</dd>
            </div>
          ))}
        </dl>
      </details>

      {!effectiveBranch ? (
        <DesignPanel testId="active-orders-placeholder" bodyClassName="p-16 text-center text-ui-subtle">
          <UtensilsCrossed className="w-16 h-16 mx-auto mb-4 opacity-30" />
          <p className="text-lg font-medium">{isAr ? 'اختر الفرع لعرض مركز الطلبات' : 'Select a branch to view the active orders'}</p>
        </DesignPanel>
      ) : loading ? (
        <div className="space-y-4">
          <p role="status" className="text-sm text-ui-muted">{isAr ? 'جار تأكيد حالة الطلبات قبل فتح الطاولات…' : 'Confirming order status before opening tables…'}</p>
          {tables.length > 0 ? floorPlan : <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-10 w-10 border-b-2 border-ui-primary" /></div>}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="space-y-3 xl:col-start-3 xl:row-start-1">
            <DesignPanel testId="active-orders-list">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-ui-text flex items-center gap-2">
                  <Clock className="w-4 h-4 text-ui-accent" />
                  {t('openOrders')}
                </h3>
                <span className="text-xs px-2 py-0.5 rounded-full bg-ui-primary-soft text-ui-accent font-bold">
                  {orders.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {(['', 'dine_in', 'takeaway', 'delivery', 'drive_thru'] as const).map((ot) => (
                  <button key={ot} aria-pressed={orderTypeFilter === ot} onClick={() => setOrderTypeFilter(ot)} className={`min-h-9 px-2.5 rounded-lg text-xs font-medium transition-colors ${orderTypeFilter === ot ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted'}`}>
                    {ot === '' ? (isAr ? 'كل الأنواع' : 'All types') : orderTypeLabel(t, ot)}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5 mb-3">
                {(['all', 'open', 'held'] as const).map((s) => (
                  <button key={s} aria-pressed={statusFilter === s} onClick={() => setStatusFilter(s)} className={`min-h-9 px-2.5 rounded-lg text-xs font-medium transition-colors ${statusFilter === s ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted'}`}>
                    {s === 'all' ? (isAr ? 'كل الحالات' : 'All statuses') : t(s)}
                  </button>
                ))}
              </div>
              <div className="space-y-2 max-h-[520px] overflow-y-auto">
                {filteredOrders.length === 0 ? (
                  <div className="text-center py-10 text-ui-subtle">
                    <UtensilsCrossed className="w-10 h-10 mx-auto mb-2 opacity-30" />
                    <p className="text-sm">{t('noOpenOrders')}</p>
                  </div>
                ) : (
                  filteredOrders.map((order) => (
                    <div key={order.id} className="p-3 rounded-xl border border-ui-border bg-ui-page-alt space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-bold text-ui-text truncate">{order.order_number}</span>
                          <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-ui-page-alt text-ui-muted">{orderTypeLabel(t, order.order_type)}</span>
                          <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-ui-warning/15 text-ui-warning">{t(order.status === 'held' ? 'holdOrder' : 'open')}</span>
                        </div>
                        <span className="text-sm font-bold text-ui-accent shrink-0">{formatCurrency(order.total, currency, lang)}</span>
                      </div>
                      <div className="text-[11px] text-ui-subtle">
                        {order.table ? `${order.table.name} · ` : ''}{formatDateTime(order.created_at, lang)}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-ui-muted">
                        <Users className="w-3.5 h-3.5" />
                        <span>{isAr ? 'المستخدم:' : 'User:'} {cashierName(order)}</span>
                      </div>
                      {canReassignCashier && cashiers.length > 0 && (
                        <select
                          value={order.cashier_id || ''}
                          onChange={(e) => void assignCashier(order, e.target.value)}
                          disabled={busy}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-ui-border bg-ui-surface-raised text-xs text-ui-text"
                        >
                          {!order.cashier_id && <option value="" disabled>{isAr ? 'اختر المستخدم' : 'Select user'}</option>}
                          {cashiers.map((c) => <option key={c.id} value={c.id}>{c.full_name || c.email || c.id}</option>)}
                        </select>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" onClick={() => resumeOrder(order)}><UtensilsCrossed className="w-3.5 h-3.5" /> {t('resumeOrder')}</Button>
                        {canPayOrder && <Button size="sm" variant="success" className="min-h-10" onClick={() => resumeOrder(order, true)}><Banknote className="w-3.5 h-3.5" /> {t('payOrder')}</Button>}
                        {canCancelOrder && <Button size="sm" variant="ghost" onClick={() => setOrderStatus(order, 'cancelled')} disabled={busy}><XCircle className="w-3.5 h-3.5" /> {t('cancelOrder')}</Button>}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </DesignPanel>
          </div>
          <div className="space-y-5 xl:col-span-2 xl:col-start-1 xl:row-start-1">
            {error && (
              <DesignPanel className="text-sm text-ui-danger border-ui-danger/30 bg-ui-danger/10" bodyClassName="p-3">
                {userFacingErrorMessage(error, isAr ? 'ar' : 'en')}
              </DesignPanel>
            )}
            {areasError && (
              <DesignPanel className="text-sm text-ui-danger border-ui-danger/30 bg-ui-danger/10" bodyClassName="p-3">
                {areasError}
              </DesignPanel>
            )}
            {floorPlan}
          </div>

        </div>
      )}

      {canManage && effectiveBranch && <QrManagement key={effectiveBranch} branchId={effectiveBranch} />}

      <Modal open={!!tableTarget} onClose={() => setTableTarget(null)} title={tableTarget?.name || ''} size="md">
        {tableTarget && (() => {
          const st = STATUS_STYLES[tableTarget.status] || STATUS_STYLES.vacant;
          const tableOrders = ordersByTable[tableTarget.id] || [];
          const area = areas.find((a) => a.id === tableTarget.area_id);
          const isDefaultTable = Boolean(area?.is_default);
          return (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${st.dot}`} />
                <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${st.badge}`}>{t(st.label)}</span>
                {area && <span className="text-xs text-ui-subtle">{area.name}</span>}
                <span className="text-xs text-ui-subtle flex items-center gap-1"><Users className="w-3.5 h-3.5" /> {tableTarget.capacity}</span>
              </div>

              {tableOrders.length > 0 ? (
                <div className="space-y-2">
                  {tableOrders.map((order) => (
                    <div key={order.id} className="rounded-xl border border-ui-border bg-ui-page-alt p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold text-ui-text">{order.order_number}</span>
                        <span className="text-sm font-bold text-ui-accent">{formatCurrency(order.total, currency, lang)}</span>
                      </div>
                      <div className="text-[11px] text-ui-subtle flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded-full bg-ui-page-alt text-ui-muted font-bold">{orderTypeLabel(t, order.order_type)}</span>
                        <span>{formatDateTime(order.created_at, lang)}</span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-ui-muted"><Users className="w-3.5 h-3.5" /><span>{isAr ? 'المستخدم:' : 'User:'} {cashierName(order)}</span></div>
                      {canReassignCashier && cashiers.length > 0 && (
                        <select value={order.cashier_id || ''} onChange={(e) => void assignCashier(order, e.target.value)} disabled={busy} className="w-full px-2.5 py-1.5 rounded-lg border border-ui-border bg-ui-surface-raised text-xs text-ui-text">
                          {!order.cashier_id && <option value="" disabled>{isAr ? 'اختر المستخدم' : 'Select user'}</option>}
                          {cashiers.map((c) => <option key={c.id} value={c.id}>{c.full_name || c.email || c.id}</option>)}
                        </select>
                      )}
                      <div className="space-y-1">
                        {orderItemsOf(order).map((item) => (
                          <div key={item.id} className="flex justify-between text-sm text-ui-muted">
                            <span className="truncate">{productName[item.product_id || ''] || '—'} × {Number(item.quantity)}</span>
                            <span className="shrink-0 font-medium">{formatCurrency(item.total, currency, lang)}</span>
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button size="sm" onClick={() => resumeOrder(order)}><UtensilsCrossed className="w-4 h-4" /> {t('resumeOrder')}</Button>
                        {canPayOrder && <Button size="sm" variant="success" onClick={() => resumeOrder(order, true)}><Banknote className="w-4 h-4" /> {t('payOrder')}</Button>}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div>
                  <p className="text-sm text-ui-muted mb-3">{isAr ? 'لا يوجد طلب مفتوح على هذه الطاولة.' : 'No open order on this table.'}</p>
                  {canCreateOrder && <Button size="lg" className="w-full" onClick={() => { startOrder(tableTarget); }}><UtensilsCrossed className="w-5 h-5" /> {t('openOrder')}</Button>}
                </div>
              )}

              {canManage && (
                <>
                  <div className="border-t border-ui-border pt-3">
                    <p className="text-xs font-bold text-ui-subtle mb-2">{isAr ? 'حالة الطاولة' : 'Table status'}</p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(['vacant', 'reserved', 'closed'] as const).map((s) => (
                        <button key={s} disabled={busy || tableTarget.status === s} onClick={() => setStatus(tableTarget.id, s)} className={`px-2 py-2 rounded-xl border text-xs font-medium transition-all disabled:opacity-40 ${STATUS_STYLES[s].badge} border-ui-border`}>{t(s)}</button>
                      ))}
                    </div>
                  </div>
                  {areasReady && <div className="flex gap-2">
                    <Button variant="outline" className="flex-1" onClick={() => openEditTable(tableTarget)}><Pencil className="w-4 h-4" /> {isAr ? 'تعديل' : 'Edit'}</Button>
                    {!isDefaultTable && (
                      <Button variant="danger" className="flex-1" data-testid="floor-archive-table" disabled={busy} onClick={() => void deleteTable(tableTarget)}><Trash2 className="w-4 h-4" /> {isAr ? 'حذف' : 'Delete'}</Button>
                    )}
                  </div>}
                </>
              )}
            </div>
          );
        })()}
      </Modal>

      <Modal
        open={mainAreaCountModal && areaEditorCurrent()}
        onClose={() => setMainAreaCountModal(false)}
        title={isAr ? 'تعديل عدد طاولات المنطقة الأساسية' : 'Edit Main Area table count'}
        size="sm"
      >
        <div className="space-y-4">
          <p className="text-sm font-medium leading-6 text-ui-muted">
            {isAr
              ? 'حدد عدد الطاولات النشطة والظاهرة في المنطقة الأساسية من 1 إلى 50.'
              : 'Choose how many Main Area tables are active and visible, from 1 to 50.'}
          </p>
          <input
            data-testid="floor-plan-main-area-count-input"
            type="number"
            min={1}
            max={50}
            value={mainAreaCount}
            onChange={(e) => setMainAreaCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
            className="w-full rounded-xl border border-ui-border bg-ui-surface-raised px-3 py-2.5 text-center text-lg font-black tabular-nums text-ui-text focus:ring-2 focus:ring-ui-ring"
          />
          <Button
            data-testid="floor-plan-main-area-count-save"
            className="w-full"
            disabled={mainAreaCountSaving}
            onClick={() => void saveMainAreaCount()}
          >
            {mainAreaCountSaving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : (isAr ? 'حفظ العدد' : 'Save count')}
          </Button>
        </div>
      </Modal>

      <Modal
        open={areaModal && areaEditorCurrent()}
        onClose={() => { if (!areaSaving) { setAreaModal(false); setAreaTarget(null); setAreaName(''); } }}
        title={areaTarget ? (isAr ? 'تعديل اسم المنطقة' : 'Rename area') : t('addArea')}
        size="sm"
      >
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void saveArea(); }}>
          <div>
            <label htmlFor="floor-area-name" className="block text-sm font-medium text-ui-muted mb-1.5">{t('areaName')}</label>
            <input
              id="floor-area-name"
              data-testid="floor-area-name"
              value={areaName}
              onChange={(event) => setAreaName(event.target.value)}
              placeholder={isAr ? 'مثال: التراس' : 'e.g. Terrace'}
              maxLength={100}
              autoComplete="off"
              required
              disabled={areaSaving}
              className="w-full px-3 py-2.5 rounded-xl border border-ui-border bg-ui-surface-raised text-sm text-ui-text focus:ring-2 focus:ring-ui-ring"
            />
            <p className="mt-1.5 text-xs text-ui-muted">{isAr ? 'تظهر المنطقة فورًا ويمكنك إضافة الطاولات إليها لاحقًا.' : 'Areas appear immediately; tables can be added later.'}</p>
          </div>
          {!areaTarget && <div>
            <label htmlFor="floor-area-table-count" className="block text-sm font-medium text-ui-muted mb-1.5">{isAr ? 'عدد الطاولات عند إنشاء المنطقة (0–100)' : 'Number of tables to create (0–100)'}</label>
            <input id="floor-area-table-count" data-testid="floor-area-table-count" type="number" min={0} max={100} step={1} value={newAreaTableCount} onChange={event => setNewAreaTableCount(event.target.value)} disabled={areaSaving} className="w-full px-3 py-2.5 rounded-xl border border-ui-border bg-ui-surface-raised text-sm text-ui-text" />
            <p className="mt-1.5 text-xs text-ui-muted">{isAr ? 'إنشاء المنطقة والطاولات في عملية واحدة. أدخل صفرًا لمنطقة فارغة.' : 'The area and its tables are created atomically. Enter zero for an empty area.'}</p>
          </div>}
          <Button data-testid="floor-area-save" type="submit" className="w-full" disabled={areaSaving || !areaName.trim() || !effectiveBranch}>
            {areaSaving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : (areaTarget ? (isAr ? 'حفظ التعديل' : 'Save changes') : (isAr ? 'إنشاء المنطقة' : 'Create area'))}
          </Button>
        </form>
      </Modal>

      <Modal open={areaEditorCurrent() && drawingArea?.branch_id === effectiveBranch}
        onClose={() => { if (!drawingSaving && !photoSaving) setDrawingArea(null); }}
        title={`${isAr ? 'رسم الصالة' : 'Draw dining area'} · ${drawingArea?.name ?? ''}`} size="2xl" manageFocus>
        {drawingArea && <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2" aria-label={isAr ? 'خلفية الصالة' : 'Room background'}>
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-ui-border px-2.5 text-sm font-semibold focus-within:ring-2 focus-within:ring-ui-primary">
              <ImagePlus size={16} aria-hidden="true" />
              {photoSaving ? (isAr ? 'جارٍ حفظ الصورة…' : 'Saving photo…') : (isAr ? 'رفع صورة للصالة' : 'Upload room photo')}
              <input className="sr-only" type="file" data-testid="floor-photo-upload" accept="image/jpeg,image/png,image/webp"
                disabled={photoSaving || drawingSaving}
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void saveRoomPhoto(file);
                }} />
            </label>
            {drawingArea.floor_background && <Button size="sm" variant="outline" disabled={photoSaving || drawingSaving} onClick={() => void saveRoomPhoto(null)}>
              {isAr ? 'إزالة الخلفية' : 'Remove background'}
            </Button>}
          </div>
          <DiningDrawingEditor key={drawingArea.id}
            tables={tables.filter(table => table.area_id === drawingArea.id && table.branch_id === effectiveBranch)}
            initial={drawingArea.floor_drawing ?? []} saving={drawingSaving || photoSaving}
            background={drawingArea.floor_background ? { areaId: drawingArea.id, photo: drawingArea.floor_background } : null}
            onSave={saveDrawing} />
        </div>}
      </Modal>

      <Modal open={tableModal && areaEditorCurrent() && tableModalBranch === effectiveBranch} onClose={() => {
        if (!tableSaving) { setTableModal(false); setEditTarget(null); }
      }} title={editTarget ? `${isAr ? 'تعديل طاولة' : 'Edit table'} · ${editTarget.name}` : t('addTable')} size="2xl">
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void saveTable(); }}>
          <fieldset disabled={tableSaving} className="min-w-0 space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="grid gap-1 text-sm font-semibold text-ui-muted">
                {t('tableName')}
                <input data-testid="floor-table-name" value={tableForm.name} disabled={editTargetIsDefault} maxLength={100} required
                  onChange={event => setTableForm(previous => ({ ...previous, name: event.target.value }))}
                  className="min-w-0 rounded-lg border border-ui-border bg-ui-surface-raised px-2 py-2 text-ui-text" />
              </label>
              <label className="grid gap-1 text-sm font-semibold text-ui-muted">
                {isAr ? 'سعة الضيوف' : 'Guest capacity'}
                <input data-testid="floor-table-capacity" type="number" min={1} max={100} required value={tableForm.capacity}
                  onChange={event => setTableForm(previous => ({ ...previous, capacity: Number(event.target.value) }))}
                  className="min-w-0 rounded-lg border border-ui-border bg-ui-surface-raised px-2 py-2 text-ui-text" />
              </label>
              <label className="grid gap-1 text-sm font-semibold text-ui-muted">
                {isAr ? 'الصالة' : 'Dining area'}
                <select value={tableForm.area_id} disabled={editTargetIsDefault}
                  onChange={event => setTableForm(previous => ({ ...previous, area_id: event.target.value }))}
                  className="min-w-0 rounded-lg border border-ui-border bg-ui-surface-raised px-2 py-2 text-ui-text">
                  {(!editTarget?.area_id || !tableForm.area_id) && <option value="">{isAr ? 'بلا صالة' : 'Unassigned'}</option>}
                  {areas.filter(area => area.branch_id === effectiveBranch).map(area => (
                    <option key={area.id} value={area.id} disabled={!editTargetIsDefault && Boolean(area.is_default)}>{area.name}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-semibold text-ui-muted">
                {isAr ? 'الشكل' : 'Shape'}
                <select data-testid="floor-table-shape" value={tableForm.shape === 'circle' ? 'round' : tableForm.shape}
                  onChange={event => setTableForm(previous => ({ ...previous, shape: event.target.value }))}
                  className="min-w-0 rounded-lg border border-ui-border bg-ui-surface-raised px-2 py-2 text-ui-text">
                  <option value="rect">{isAr ? 'مستطيلة' : 'Rectangle'}</option>
                  <option value="round">{isAr ? 'دائرية' : 'Round'}</option>
                  <option value="square">{isAr ? 'مربعة' : 'Square'}</option>
                </select>
              </label>
            </div>
            <div className="space-y-2">
              <p className="text-sm text-ui-muted">{isAr ? 'اسحب الطاولة على خريطة الصالة أو حرّكها بالأسهم.' : 'Drag the table on the map or move it with the arrow keys.'}</p>
              <DiningMap key={tableForm.area_id} tables={currentAreaTables(tableForm.area_id).filter(table => table.id !== editTarget?.id)}
                background={editedArea?.floor_background ? { areaId: editedArea.id, photo: editedArea.floor_background } : null}
                drawing={editedArea?.floor_drawing}
                draft={{
                  table: {
                    id: editTarget?.id ?? 'pending-table', branch_id: effectiveBranch, area_id: tableForm.area_id || null,
                    name: tableForm.name.trim() || (isAr ? 'طاولة جديدة' : 'New table'), capacity: tableForm.capacity,
                    shape: tableForm.shape, layout: normalizeTableLayout(tableForm), status: editTarget?.status ?? 'vacant',
                    created_at: editTarget?.created_at ?? '', updated_at: editTarget?.updated_at ?? '', is_active: true,
                  },
                  onMove: layout => setTableForm(previous => ({ ...previous, ...layout })),
                }} />
            </div>
            <details className="rounded-lg border border-ui-border p-2">
              <summary className="cursor-pointer text-sm font-semibold">{isAr ? 'ضبط الموقع والأبعاد' : 'Position and dimensions'}</summary>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {([
                  ['x', 'يمينًا من الحافة اليسرى', 'From left', 0, 5000],
                  ['y', 'من أعلى', 'From top', 0, 5000],
                  ['w', 'العرض', 'Width', 70, 800],
                  ['h', 'الارتفاع', 'Height', 46, 800],
                ] as const).map(([key, ar, en, min, max]) => (
                  <label key={key} className="grid min-w-0 gap-1 text-xs font-semibold text-ui-muted">
                    {isAr ? ar : en}
                    <input type="number" min={min} max={max} value={tableForm[key]}
                      onChange={event => setTableForm(previous => ({ ...previous, [key]: Number(event.target.value) }))}
                      className="min-w-0 rounded-lg border border-ui-border bg-ui-surface-raised px-2 py-2 text-ui-text" />
                  </label>
                ))}
              </div>
            </details>
            <Button type="submit" className="w-full" data-testid="floor-table-save">
              {tableSaving ? (isAr ? 'جارٍ الحفظ…' : 'Saving…') : (isAr ? 'حفظ الطاولة' : 'Save table')}
            </Button>
          </fieldset>
        </form>
      </Modal>
    </DesignSurface>
  );
}
