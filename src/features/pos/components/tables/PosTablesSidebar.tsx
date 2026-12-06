import { useEffect, useMemo, useState } from 'react';
import { Bike, Car, Grid2X2, Map, ListOrdered, Pencil, Search, ShoppingBag, Utensils } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { Modal } from '@/components/Modal';
import { Button } from '@/components/Button';
import { useCan } from '@/lib/permissions';
import * as api from '@/api';
import type { DiningArea, DiningTable, Order, OrderItem, RpcResult } from '@/lib/types';
import type { OrderKitchenSend } from '../../types';
import { TableCard, TABLE_TILE_STATES } from './TableCard';

type TableFilter = 'all' | 'available' | 'occupied';

interface PosTablesSidebarProps {
  branchId: string;
  tables: DiningTable[];
  areas: DiningArea[];
  ordersByTable: Record<string, Order[]>;
  itemsByOrder: Record<string, OrderItem[]>;
  kitchenSendsByOrder: Record<string, OrderKitchenSend[]>;
  currency: string;
  activeTableId: string | null;
  activeOrderId: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectTable: (table: DiningTable) => void;
  onSelectOrder?: (order: Order) => void;
  onTransferOrder?: (order: Order, table: DiningTable) => void;
  onStartQuick?: () => void;
  onStartDelivery?: () => void;
  onStartDriveThru?: () => void;
  onOpenActiveOrders?: () => void;
  onSelectTakeaway?: () => void;
  onSelectDelivery?: () => void;
  activeOrderType?: string;
}

export function PosTablesSidebar(props: PosTablesSidebarProps) {
  const {
    branchId,
    tables,
    areas,
    ordersByTable,
    itemsByOrder,
    kitchenSendsByOrder,
    currency,
    activeTableId,
    activeOrderId,
    collapsed,
    onToggleCollapse,
    onSelectTable,
    onSelectOrder,
    onTransferOrder,
    onStartQuick,
    onStartDelivery,
    onStartDriveThru,
    onOpenActiveOrders,
    onSelectTakeaway,
    onSelectDelivery,
  } = props;
  const { lang } = useLanguage();
  const { show } = useToast();
  const can = useCan();
  const isAr = lang === 'ar';
  const canManageFloorPlan = can('floor_plan.manage');
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<TableFilter>('all');
  const [floorView, setFloorView] = useState(false);
  const [flowStarted, setFlowStarted] = useState(false);
  const [selectedAreaId, setSelectedAreaId] = useState('');
  const [countModalOpen, setCountModalOpen] = useState(false);
  const [mainAreaCount, setMainAreaCount] = useState(50);
  const [savingCount, setSavingCount] = useState(false);
  const [billSelectionTable, setBillSelectionTable] = useState<DiningTable | null>(null);

  useEffect(() => {
    const handleExternalFlowStart = () => setFlowStarted(true);
    const handleShowLanding = () => setFlowStarted(false);
    window.addEventListener('pos:order-flow-started', handleExternalFlowStart);
    window.addEventListener('pos:show-tables-landing', handleShowLanding);
    return () => {
      window.removeEventListener('pos:order-flow-started', handleExternalFlowStart);
      window.removeEventListener('pos:show-tables-landing', handleShowLanding);
    };
  }, []);

  const orderedAreas = useMemo(
    () => [...areas].sort((a, b) => Number(Boolean(b.is_default)) - Number(Boolean(a.is_default)) || a.sort_order - b.sort_order || a.name.localeCompare(b.name)),
    [areas],
  );

  useEffect(() => {
    if (selectedAreaId && !orderedAreas.some((area) => area.id === selectedAreaId)) setSelectedAreaId('');
  }, [orderedAreas, selectedAreaId]);

  const isOccupied = (table: DiningTable) =>
    Boolean(ordersByTable[table.id]?.length) || table.status === 'occupied';
  const isAvailable = (table: DiningTable) => !isOccupied(table) && table.status === 'vacant';

  const areaTables = useMemo(
    () => selectedAreaId ? tables.filter((table) => table.area_id === selectedAreaId) : tables,
    [tables, selectedAreaId],
  );

  const occupiedCount = areaTables.filter(isOccupied).length;
  const availableCount = areaTables.filter(isAvailable).length;
  const query = searchQuery.trim().toLowerCase();
  const matchesFilters = (table: DiningTable) => {
    if (filter === 'available' && !isAvailable(table)) return false;
    if (filter === 'occupied' && !isOccupied(table)) return false;
    return !query || table.name.toLowerCase().includes(query)
      || (ordersByTable[table.id] ?? []).some((order) => order.order_number?.toLowerCase().includes(query));
  };

  const groups = orderedAreas.map((area) => ({
    id: area.id, name: area.name, tables: tables.filter((table) => table.area_id === area.id),
  }));
  const knownAreas = new Set(orderedAreas.map((area) => area.id));
  const unassigned = tables.filter((table) => !table.area_id || !knownAreas.has(table.area_id));
  if (unassigned.length) groups.push({
    id: '', name: orderedAreas.length ? (isAr ? 'طاولات بلا منطقة' : 'Unassigned tables') : (isAr ? 'الطاولات' : 'Tables'),
    tables: unassigned,
  });
  const visibleGroups = groups.filter((group) => !selectedAreaId || group.id === selectedAreaId)
    .map((group) => ({ ...group, visible: group.tables.filter(matchesFilters)
      .sort((a, b) => a.name.localeCompare(b.name, lang, { numeric: true })) }))
    .filter((group) => group.visible.length);

  const defaultArea = useMemo(() => orderedAreas.find((area) => area.is_default) || null, [orderedAreas]);
  const defaultAreaCount = useMemo(
    () => defaultArea ? tables.filter((table) => table.area_id === defaultArea.id).length : 0,
    [tables, defaultArea],
  );

  const openMainAreaCountEditor = () => {
    setMainAreaCount(Math.max(1, defaultAreaCount || 1));
    setCountModalOpen(true);
  };

  const saveMainAreaCount = async () => {
    const nextCount = Math.trunc(Number(mainAreaCount));
    if (!branchId || nextCount < 1 || nextCount > 50) {
      show(isAr ? 'عدد الطاولات يجب أن يكون من 1 إلى 50.' : 'Table count must be between 1 and 50.', 'error');
      return;
    }

    setSavingCount(true);
    try {
      const { data, error } = await api.floorPlan.setMainAreaTableCount({
        p_branch_id: branchId,
        p_count: nextCount,
      });
      if (error) {
        show(error.message, 'error');
        return;
      }

      const result = data as (RpcResult & { main_area_table_count?: number }) | null;
      if (!result?.success) {
        const message = result?.error === 'MAIN_AREA_TABLE_LIMIT_BUSY'
          ? (isAr
            ? 'لا يمكن تقليل العدد لأن هناك طاولة أعلى من العدد المطلوب مشغولة أو عليها طلب مفتوح.'
            : 'Cannot reduce the count because a table above the requested limit is occupied or has an open order.')
          : result?.error === 'PERMISSION_DENIED'
            ? (isAr ? 'لا تملك صلاحية إدارة مخطط الطاولات.' : 'You do not have floor-plan management permission.')
            : result?.detail || result?.error || (isAr ? 'تعذر تعديل عدد الطاولات.' : 'Could not update the table count.');
        show(message, 'error');
        return;
      }

      show(
        isAr ? `تم ضبط المنطقة الأساسية على ${nextCount} طاولة.` : `Main Area set to ${nextCount} tables.`,
        'success',
      );
      setCountModalOpen(false);
    } finally {
      setSavingCount(false);
    }
  };

  // The POS is tables-first. Once a real table/order is selected, or the
  // operator explicitly starts a quick non-table order, the landing disappears
  // and gives the entire selling area back to products + cart.
  if (activeTableId || activeOrderId || flowStarted) return null;

  if (collapsed) {
    return (
      <aside className="flex h-full w-14 shrink-0 flex-col items-center border-e border-ui-border bg-ui-surface py-3">
        <button type="button" onClick={onToggleCollapse} title={isAr ? 'إظهار الطاولات' : 'Show tables'} className="flex h-10 w-10 items-center justify-center rounded-xl border border-ui-border bg-ui-page text-ui-text"><Utensils className="h-5 w-5" /></button>
        <span className="mt-2 rounded-full bg-ui-primary px-1.5 text-[10px] font-black text-ui-primary-fg">{occupiedCount}</span>
      </aside>
    );
  }

  const filters: Array<{ id: TableFilter; ar: string; en: string; count: number }> = [
    { id: 'all', ar: 'الكل', en: 'All', count: areaTables.length },
    { id: 'available', ar: 'متاحة', en: 'Available', count: availableCount },
    { id: 'occupied', ar: 'مشغولة', en: 'Occupied', count: occupiedCount },
  ];

  const startQuick = () => {
    const action = onStartQuick || onSelectTakeaway;
    if (!action) return;
    action();
    setFlowStarted(true);
  };

  const startDelivery = () => {
    if (onStartDelivery) {
      onStartDelivery();
      return;
    }
    if (!onSelectDelivery) return;
    onSelectDelivery();
    setFlowStarted(true);
  };

  return (
    <aside data-testid="pos-tables-workspace" className="flex h-full min-h-0 w-screen min-w-0 max-w-full shrink-0 flex-col border-e border-ui-border bg-ui-surface lg:w-[calc(100vw-380px)] xl:w-[calc(100vw-410px)] 2xl:w-[calc(100vw-440px)]">
      <div className="shrink-0 border-b border-ui-border px-3 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-black text-ui-text sm:text-lg">{isAr ? 'الطاولات' : 'Tables'}</h2>
            <p className="mt-0.5 hidden text-[11px] font-bold text-ui-subtle sm:block">{isAr ? 'اختر طاولة أو ابدأ نوع طلب من الاختصارات' : 'Choose a table or start an order from the shortcuts'}</p>
          </div>

          <div data-testid="pos-tables-landing-actions" className="grid w-full grid-cols-2 gap-1.5 sm:w-auto sm:grid-cols-4 sm:gap-2">
            {(onStartQuick || onSelectTakeaway) && (
              <button
                type="button"
                data-testid="pos-start-quick-order"
                onClick={startQuick}
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-ui-primary px-2.5 text-xs font-black text-ui-primary-fg shadow-ui-sm transition hover:bg-ui-primary-hover active:scale-[0.98] sm:h-10 sm:px-3"
              >
                <ShoppingBag className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                {isAr ? 'طلب سريع' : 'Quick order'}
              </button>
            )}
            {(onStartDelivery || onSelectDelivery) && (
              <button
                type="button"
                data-testid="pos-tables-start-delivery"
                onClick={startDelivery}
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-ui-border bg-ui-page px-2.5 text-xs font-black text-ui-text transition hover:border-ui-primary hover:text-ui-primary active:scale-[0.98] sm:h-10 sm:px-3"
              >
                <Bike className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                {isAr ? 'دليفري' : 'Delivery'}
              </button>
            )}
            {onStartDriveThru && (
              <button
                type="button"
                data-testid="pos-tables-start-drive-thru"
                onClick={onStartDriveThru}
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-ui-border bg-ui-page px-2.5 text-xs font-black text-ui-text transition hover:border-ui-primary hover:text-ui-primary active:scale-[0.98] sm:h-10 sm:px-3"
              >
                <Car className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                {isAr ? 'درايف ثرو' : 'Drive thru'}
              </button>
            )}
            {onOpenActiveOrders && (
              <button
                type="button"
                data-testid="pos-tables-active-orders"
                onClick={onOpenActiveOrders}
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-ui-border bg-ui-page px-2.5 text-xs font-black text-ui-text transition hover:border-ui-primary hover:text-ui-primary active:scale-[0.98] sm:h-10 sm:px-3"
              >
                <ListOrdered className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                {isAr ? 'الطلبات النشطة' : 'Active orders'}
              </button>
            )}
          </div>
        </div>

        {orderedAreas.length > 0 && (
          <div className="mt-2 flex items-center gap-1.5">
            <div data-testid="pos-table-area-tabs" className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button type="button" aria-pressed={!selectedAreaId} onClick={() => setSelectedAreaId('')}
                className="min-h-8 shrink-0 rounded-lg border border-ui-border px-2.5 text-xs font-bold aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
                {isAr ? 'كل المناطق' : 'All areas'}
              </button>
              {orderedAreas.map((area) => {
                const count = tables.filter((table) => table.area_id === area.id).length;
                const active = selectedAreaId === area.id;
                return (
                  <button
                    key={area.id}
                    type="button"
                    data-testid={`pos-table-area-${area.id}`}
                    aria-pressed={active}
                    onClick={() => setSelectedAreaId(area.id)}
                    className={`flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-black transition ${active ? 'border-ui-primary bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'border-ui-border bg-ui-page text-ui-muted hover:border-ui-primary hover:text-ui-text'}`}
                  >
                    <span>{area.name}</span>
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${active ? 'bg-white/20' : 'bg-ui-surface'}`}>{count}</span>
                  </button>
                );
              })}
            </div>
            {canManageFloorPlan && defaultArea && (!selectedAreaId || selectedAreaId === defaultArea.id) && (
              <button
                type="button"
                data-testid="pos-main-area-count-edit"
                onClick={openMainAreaCountEditor}
                className="flex h-8 shrink-0 items-center gap-1 rounded-lg border border-ui-border bg-ui-page px-2.5 text-xs font-black text-ui-text transition hover:border-ui-primary hover:text-ui-primary"
              >
                <Pencil className="h-3.5 w-3.5" />
                {isAr ? 'تعديل العدد' : 'Edit count'}
              </button>
            )}
          </div>
        )}

        <div className="mt-2 flex flex-col gap-1.5 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ui-muted" />
            <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder={isAr ? 'ابحث برقم الطاولة أو الطلب...' : 'Search table or order...'} className="h-9 w-full rounded-xl border border-ui-border bg-ui-page ps-9 pe-3 text-xs font-bold text-ui-text outline-none focus:border-ui-primary sm:h-10 sm:text-sm" />
          </div>

          <button
            type="button"
            data-testid="pos-floor-view-toggle"
            aria-pressed={floorView}
            onClick={() => setFloorView((value) => !value)}
            className="inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-ui-border bg-ui-page px-2.5 text-xs font-black text-ui-muted aria-pressed:border-ui-primary aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary focus-visible:ring-2 focus-visible:ring-ui-primary"
          >
            {floorView ? <Grid2X2 aria-hidden="true" className="h-4 w-4" /> : <Map aria-hidden="true" className="h-4 w-4" />}
            {isAr ? 'خريطة الصالة' : 'Floor map'}
          </button>

          <div className="grid min-w-0 grid-cols-3 gap-1.5" data-testid="pos-table-filters">
            {filters.map((item) => (
              <button key={item.id} type="button" onClick={() => setFilter(item.id)} className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-black transition sm:py-2 ${filter === item.id ? 'border-ui-primary bg-ui-primary text-ui-primary-fg' : 'border-ui-border bg-ui-page text-ui-muted hover:border-ui-primary'}`}>
                {isAr ? item.ar : item.en} <span className="ms-1 opacity-70">{item.count}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-y-contain p-3 sm:p-4">
        <ul aria-label={isAr ? 'حالات الطاولات' : 'Table statuses'} className="flex flex-wrap gap-x-2.5 gap-y-1 text-[10px] text-ui-muted sm:text-[11px]">
          {Object.entries(TABLE_TILE_STATES).map(([key, state]) => (
            <li key={key} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`h-3 w-3 rounded border ${state.tone}`} />{isAr ? state.ar : state.en}
            </li>
          ))}
        </ul>
        {visibleGroups.length > 0 ? (
          <div data-testid="pos-table-grid" className="space-y-4">
            {visibleGroups.map((group) => {
              const ordered = floorView
                ? [...group.visible].sort((a, b) => (a.layout?.y ?? 0) - (b.layout?.y ?? 0) || (a.layout?.x ?? 0) - (b.layout?.x ?? 0))
                : group.visible;
              // Use stored geometry only if all visible tiles fit without collisions.
              // Default table sets often all start at (0, 0); keep those readable in a grid.
              const tiles = ordered.map((table) => ({
                left: Number(table.layout?.x),
                top: Number(table.layout?.y),
                width: Math.max(112, Number(table.layout?.w) || 112),
                height: Math.max(106, Number(table.layout?.h) || 106),
              }));
              const positioned = floorView && tiles.every((tile, index) =>
                tile.left >= 0 && tile.top >= 0 && tile.left + tile.width <= 3000 && tile.top + tile.height <= 2200
                && tiles.slice(0, index).every((other) =>
                  tile.left + tile.width <= other.left || other.left + other.width <= tile.left
                  || tile.top + tile.height <= other.top || other.top + other.height <= tile.top),
              );
              return (
              <section key={group.id} aria-label={group.name}>
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
                  <h3 className="text-sm font-bold text-ui-text">{group.name}</h3>
                  <span className="text-xs tabular-nums text-ui-muted">
                    {group.tables.filter(isOccupied).length}/{group.tables.length} {isAr ? 'مشغولة' : 'occupied'}
                  </span>
                </div>
                <div className={positioned ? "overflow-auto rounded-2xl border border-ui-border bg-ui-page-alt p-3" : undefined}>
                <div
                  data-testid={floorView ? `pos-floor-map-${group.id}` : undefined}
                  className={positioned ? "relative" : floorView
                    ? "grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2 rounded-2xl border border-dashed border-ui-border-strong bg-ui-page-alt p-3 sm:gap-3 sm:p-4"
                    : "grid grid-cols-[repeat(auto-fill,minmax(3rem,1fr))] gap-1.5 sm:grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))]"}
                  style={positioned ? { minWidth: Math.max(...tiles.map((tile) => tile.left + tile.width)), minHeight: Math.max(...tiles.map((tile) => tile.top + tile.height)) } : undefined}
                >
                  {ordered.map((table, index) => (
                    <div key={table.id} className={positioned ? "absolute" : "min-w-0"} style={positioned ? tiles[index] : undefined}>
                    <TableCard table={table} orders={ordersByTable[table.id] || []}
                      itemsByOrder={itemsByOrder} kitchenSendsByOrder={kitchenSendsByOrder}
                      currency={currency} isSelected={activeTableId === table.id} mapTile={floorView}
                      onSelect={(selectedTable) => {
                        if (onSelectOrder && (ordersByTable[selectedTable.id] || []).length > 1) {
                          setBillSelectionTable(selectedTable);
                        } else onSelectTable(selectedTable);
                      }}
                      onTransfer={onTransferOrder} />
                    </div>
                  ))}
                </div>
                </div>
              </section>
              );
            })}
          </div>
        ) : <div className="py-12 text-center text-sm font-bold text-ui-muted">{isAr ? 'لا توجد طاولات مطابقة' : 'No matching tables'}</div>}
      </div>

      <Modal
        open={!!billSelectionTable}
        onClose={() => setBillSelectionTable(null)}
        title={billSelectionTable
          ? (isAr ? `حسابات طاولة ${billSelectionTable.name}` : `Bills on table ${billSelectionTable.name}`)
          : ''}
        size="sm"
      >
        <div className="space-y-3" data-testid="pos-sidebar-multiple-bills">
          <p className="text-xs text-ui-subtle">{isAr
            ? 'كل عميل له حساب مستقل على الطاولة نفسها. اختر الحساب المطلوب ولا تسدد حساب عميل آخر.'
            : 'Each guest has an independent bill on this table. Choose the intended bill.'}</p>
          {(billSelectionTable ? ordersByTable[billSelectionTable.id] || [] : []).map((bill) => (
            <Button key={bill.id} variant="outline" className="w-full justify-between"
              onClick={() => { setBillSelectionTable(null); onSelectOrder?.(bill); }}>
              <span>#{bill.order_number}</span>
              <span>{Number(bill.total).toFixed(2)}</span>
            </Button>
          ))}
        </div>
      </Modal>
      <Modal
        open={countModalOpen}
        onClose={() => setCountModalOpen(false)}
        title={isAr ? 'تعديل عدد طاولات المنطقة الأساسية' : 'Edit Main Area table count'}
        size="sm"
      >
        <div className="space-y-4">
          <p className="text-sm font-medium leading-6 text-ui-muted">
            {isAr
              ? 'حدد عدد الطاولات الظاهرة والنشطة في Main Area. الطاولات الأعلى من العدد ستبقى محفوظة في النظام ولكن لن تظهر للبيع.'
              : 'Choose how many Main Area tables are active and visible. Higher table numbers stay preserved but are hidden from selling.'}
          </p>
          <div>
            <label className="mb-1.5 block text-sm font-bold text-ui-text">
              {isAr ? 'عدد الطاولات' : 'Table count'}
            </label>
            <input
              data-testid="pos-main-area-count-input"
              type="number"
              min={1}
              max={50}
              value={mainAreaCount}
              onChange={(event) => setMainAreaCount(Math.max(1, Math.min(50, Number(event.target.value) || 1)))}
              className="w-full rounded-xl border border-ui-border bg-ui-surface-raised px-3 py-2.5 text-center text-lg font-black tabular-nums text-ui-text focus:ring-2 focus:ring-ui-ring"
            />
          </div>
          <Button
            data-testid="pos-main-area-count-save"
            className="w-full"
            disabled={savingCount}
            onClick={() => void saveMainAreaCount()}
          >
            {savingCount ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : (isAr ? 'حفظ العدد' : 'Save count')}
          </Button>
        </div>
      </Modal>
    </aside>
  );
}
