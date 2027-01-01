import { WorkspaceScrollRow } from '@/components/WorkspaceToolbar';
import { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { RefreshCw, ChefHat, CheckCircle2, UtensilsCrossed, Volume2, VolumeX, AlertTriangle, User, Clock, ShoppingBag, Truck, Maximize2, Minimize2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { useBranches } from '@/hooks/useBranches';
import { isAuthSessionError } from '@/lib/authSessionError';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { DesignSurface, DesignPageHeader } from '@/components/design/DesignSurface';
import { Button } from '@/components/Button';
import { Select } from '@/components/Input';
import { supabase } from '@/api';
import { catalog, type KitchenCardContext } from '@/api/domains/catalog';
import { subscribePosRealtime } from '@/features/pos/services/posRealtime';
import type { KitchenQueueItem, KitchenStation } from '@/lib/types';
import { KitchenCompletedHistory } from '../components/KitchenCompletedHistory';
import { useQrNotificationTone } from '@/features/qr/useQrNotificationTone';
import { hasGenuinelyNewKitchenSend, kitchenSentLineKeys, type KitchenTransferNotice } from '../utils/kitchenSendNotice';

import { kitchenSendCards } from '../utils/kitchenSendCards';

function elapsedColor(seconds: number): string {
  if (seconds > 600) return 'text-ui-danger font-bold';
  if (seconds > 300) return 'text-ui-warning font-semibold';
  return 'text-ui-success';
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function statusBadge(s: string, ar: boolean) {
  if (s === 'cooking') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-ui-warning-soft px-2 py-0.5 text-xs font-bold text-ui-warning">
        <ChefHat className="h-3 w-3" />
        {ar ? 'جاري التحضير' : 'Cooking'}
      </span>
    );
  }
  if (s === 'ready') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-ui-success-soft px-2 py-0.5 text-xs font-bold text-ui-success">
        <CheckCircle2 className="h-3 w-3" />
        {ar ? 'جاهز للتقديم' : 'Ready'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-ui-info-soft px-2 py-0.5 text-xs font-bold text-ui-info">
      <Clock className="h-3 w-3" />
      {ar ? 'جديد' : 'New'}
    </span>
  );
}

function orderTypeBadge(type: string | null | undefined, ar: boolean) {
  if (type === 'delivery') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2 py-0.5 text-xs font-bold text-sky-700 dark:text-sky-300">
        <Truck className="h-3 w-3" />
        {ar ? 'توصيل' : 'Delivery'}
      </span>
    );
  }
  if (type === 'takeaway') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-bold text-amber-700 dark:text-amber-300">
        <ShoppingBag className="h-3 w-3" />
        {ar ? 'سفري' : 'Takeaway'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-ui-primary-soft px-2 py-0.5 text-xs font-bold text-ui-primary">
      <UtensilsCrossed className="h-3 w-3" />
      {ar ? 'صالة' : 'Dine-In'}
    </span>
  );
}

function modifierText(value: unknown, ar: boolean): string {
  if (!value) return '';
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(parsed)) return typeof value === 'string' ? value : '';
    return parsed
      .map((m: { option_name?: string; option_name_en?: string | null }) => ar ? (m.option_name || m.option_name_en || '') : (m.option_name_en || m.option_name || ''))
      .filter(Boolean)
      .join(' · ');
  } catch {
    return typeof value === 'string' ? value : '';
  }
}

export function KitchenDisplayPage() {
  const { user } = useAuth();
  const branchFilter = useBranchFilter();
  const can = useCan();
  const canViewKds = Boolean(user) && can('pos.kds_view');
  const canUpdateKds = canViewKds && can('pos.kds_update');
  const accessScope = JSON.stringify([user?.id, branchFilter, canViewKds, canUpdateKds]);

  return (
    <KitchenDisplay
      key={accessScope}
      branchFilter={branchFilter}
      canViewKds={canViewKds}
      canUpdateKds={canUpdateKds}
    />
  );
}

function KitchenDisplay({ branchFilter, canViewKds, canUpdateKds }: {
  branchFilter: string | null;
  canViewKds: boolean;
  canUpdateKds: boolean;
}) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const restoreExpandFocus = useRef(false);
  const toggleExpanded = useCallback(() => {
    restoreExpandFocus.current = true;
    setExpanded(value => !value);
  }, []);
  useEffect(() => {
    if (restoreExpandFocus.current) {
      restoreExpandFocus.current = false;
      expandButton.current?.focus({ preventScroll: true });
    }
    if (!expanded) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') toggleExpanded();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [expanded, toggleExpanded]);
  const [station, setStation] = useState('');
  const [view, setView] = useState<'active' | 'completed'>('active');
  const [queue, setQueue] = useState<{ scope: string; items: KitchenQueueItem[] } | null>(null);
  const [stations, setStations] = useState<KitchenStation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshInterrupted, setRefreshInterrupted] = useState(false);
  const sessionRecovery = useRef<Promise<boolean> | null>(null);
  const legacyQueue = useRef(false);
  const loadSequence = useRef(0);
  const noticeSequence = useRef(0);
  const queueReads = useRef(new Map<string, { pending: boolean; promise: Promise<void> }>());
  const queueScope = JSON.stringify([branchFilter, station, canViewKds]);
  const visibleQueue = queue?.scope === queueScope ? queue : null;
  const items = visibleQueue?.items ?? [];
  const cards = useMemo(() => kitchenSendCards(visibleQueue?.items ?? []), [visibleQueue]);
  const { branches } = useBranches();
  const branchName = canViewKds ? branches.find((branch) => branch.id === branchFilter)?.name : undefined;
  const currentQueueScope = useRef(queueScope);
  currentQueueScope.current = queueScope;
  useEffect(() => () => { loadSequence.current++; noticeSequence.current++; queueReads.current.clear(); }, []);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [orderContext, setOrderContext] = useState<Record<string, KitchenCardContext>>({});
  const previousKitchenOrders = useRef<Set<string> | null>(null);
  const previousQueueReadAt = useRef<number | null>(null);
  const [transferNotices, setTransferNotices] = useState<KitchenTransferNotice[]>([]);
  const [noticeError, setNoticeError] = useState(false);
  const [newOrderSignal, setNewOrderSignal] = useState(0);
  const [arrivalNotice, setArrivalNotice] = useState(false);
  const bell = useQrNotificationTone(newOrderSignal, soundEnabled && canViewKds, 'once', queueScope);
  const statusWritesRef = useRef(new Set<string>());
  const [pendingStatusWrites, setPendingStatusWrites] = useState<ReadonlySet<string>>(new Set());

  const loadStations = useCallback(async () => {
    if (!branchFilter || !canViewKds) {
      setStations([]);
      setStation('');
      return;
    }
    try {
      const { data, error } = await supabase.rpc('get_my_kitchen_stations', { p_branch_id: branchFilter });
      if (error) throw error;
      const allowed = (Array.isArray(data) ? data : []) as KitchenStation[];
      setStations(allowed);
      setStation((current) => current && allowed.some((s) => s.code === current) ? current : '');
    } catch (error) {
      setStations([]);
      setLoadError(userFacingErrorMessage(error, ar ? 'ar' : 'en'));
    }
  }, [ar, branchFilter, canViewKds]);

  const loadNotices = useCallback(async () => {
    const sequence = ++noticeSequence.current;
    const current = () => sequence === noticeSequence.current && currentQueueScope.current === queueScope;
    if (!branchFilter || !canViewKds) {
      setTransferNotices([]);
      setNoticeError(false);
      return;
    }
    try {
      const { data, error } = await supabase.rpc('get_kitchen_transfer_notices', {
        p_branch_id: branchFilter,
        p_station: station || null,
        p_limit: 24,
      });
      if (!current()) return;
      if (error) throw error;
      const result = data as { success?: boolean; rows?: KitchenTransferNotice[] } | null;
      if (!result?.success || !Array.isArray(result.rows)) throw new Error('KDS_TRANSFER_NOTICES_UNAVAILABLE');
      setTransferNotices(result.rows);
      setNoticeError(false);
    } catch {
      // Notices are supplemental; a failure must not disguise the main KDS
      // queue or erase already-sent work.
      if (current()) setNoticeError(true);
    }
  }, [branchFilter, canViewKds, queueScope, station]);

  const readKitchen = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const isCurrent = () => sequence === loadSequence.current && currentQueueScope.current === queueScope;
    const readStartedAt = Date.now();
    setLoading(true);
    try {
      if (!branchFilter || !canViewKds) {
        setQueue(null);
        setOrderContext({});
        previousKitchenOrders.current = null;
        previousQueueReadAt.current = null;
        setLoadError(userFacingErrorMessage(!canViewKds ? 'POS_KDS_VIEW_REQUIRED' : 'BRANCH_REQUIRED', ar ? 'ar' : 'en'));
        return;
      }
      // Display refresh is READ-ONLY: elapsed time must never silently mark
      // a real order as served/completed or alter its inventory/payment state.
      // Authorized staff can still use the explicit status controls below.
      const queueParams = { p_station: station || null, p_branch_id: branchFilter };
      const readQueue = async () => {
        if (!legacyQueue.current) {
          const snapshot = await catalog.getKitchenDisplayQueue(queueParams);
          if (snapshot.error?.code !== 'PGRST202') return { ...snapshot, enriched: true as const };
          legacyQueue.current = true;
        }
        const result = await supabase.rpc('get_kitchen_queue', queueParams);
        return { ...result, enriched: false as const };
      };
      let result = await readQueue();
      if (!isCurrent()) return;
      if (isAuthSessionError(result.error)) {
        if (!sessionRecovery.current) {
          sessionRecovery.current = supabase.auth.refreshSession()
            .then(({ data, error }) => !error && Boolean(data.session))
            .catch(() => false)
            .finally(() => { sessionRecovery.current = null; });
        }
        if (await sessionRecovery.current && isCurrent()) result = await readQueue();
      }
      if (!isCurrent()) return;
      if (result.error) throw result.error;
      setRefreshInterrupted(false);
      setLoadError('');
      const data = result.data;
      const newItems = (data ?? []) as KitchenQueueItem[];
      const currentIds = kitchenSentLineKeys(newItems);
      if (hasGenuinelyNewKitchenSend(previousKitchenOrders.current, newItems, previousQueueReadAt.current)) {
        setNewOrderSignal(signal => signal + 1);
        setArrivalNotice(true);
      }
      // Sent-at survives reassignment and quantity splitting. A new order ID
      // alone must never cause another cooking bell or printer dispatch.
      // Retain a bounded history of sends seen in this station/session so a
      // temporarily absent ticket cannot ring again when reconnect restores it.
      const earlierIds = [...(previousKitchenOrders.current ?? [])].filter(id => !currentIds.has(id));
      previousKitchenOrders.current = new Set([...earlierIds, ...currentIds].slice(-8192));
      previousQueueReadAt.current = readStartedAt;
      setQueue({ scope: queueScope, items: newItems });
      void loadNotices();

      if (result.enriched) {
        setOrderContext(Object.fromEntries((result.data ?? []).map(item => [item.order_id, item.display_context])));
        return;
      }

      const orderIds = [...new Set(newItems.map((item) => item.order_id).filter(Boolean))];
      if (orderIds.length === 0) {
        setOrderContext({});
        setLoadError('');
        return;
      }

      const { data: contextRows, error: contextError } = await catalog.getKitchenOrderContext({
        p_order_ids: orderIds,
        p_branch_id: branchFilter,
      });
      if (!isCurrent()) return;
      if (contextError) {
        setOrderContext({});
        // Supplementary metadata must not generate a queue failure.
        return;
      }

      const orderTypeMap = new Map<string, string>();
      try {
        const { data: ords } = await supabase
          .from('orders')
          .select('id, order_type')
          .eq('branch_id', branchFilter)
          .in('id', orderIds);
        if (ords) {
          for (const o of (ords as { id: string; order_type: string }[])) {
            orderTypeMap.set(o.id, o.order_type);
          }
        }
      } catch {
        // Supplementary order_type fetch is non-critical
      }

      if (!isCurrent()) return;
      const nextContext: Record<string, KitchenCardContext> = {};
      for (const row of (contextRows ?? []) as { order_id: string; table_name: string | null; operator_name: string | null }[]) {
        nextContext[row.order_id] = {
          table_name: row.table_name,
          operator_name: row.operator_name,
          order_type: orderTypeMap.get(row.order_id) || null,
        };
      }
      setOrderContext(nextContext);
      setLoadError('');
    } catch (error) {
      if (!isCurrent()) return;
      if (isAuthSessionError(error) || !navigator.onLine || /fetch|network|timeout/i.test(String((error as Error)?.message ?? error))) {
        setRefreshInterrupted(true);
        setLoadError('');
      } else {
        setRefreshInterrupted(false);
        setLoadError(userFacingErrorMessage(error, ar ? 'ar' : 'en'));
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [ar, branchFilter, station, canViewKds, loadNotices, queueScope]);

  const load = useCallback(() => {
    const current = queueReads.current.get(queueScope);
    if (current) {
      current.pending = true;
      return current.promise;
    }
    const read = { pending: false, promise: Promise.resolve() };
    read.promise = Promise.resolve().then(async () => {
      do {
        read.pending = false;
        if (currentQueueScope.current !== queueScope || queueReads.current.get(queueScope) !== read) break;
        await readKitchen();
      } while (read.pending);
    }).finally(() => {
      // A retired A request must not remove the replacement A registration.
      if (queueReads.current.get(queueScope) === read) queueReads.current.delete(queueScope);
    });
    queueReads.current.set(queueScope, read);
    return read.promise;
  }, [queueScope, readKitchen]);

  useLayoutEffect(() => {
    // Retire same-scope and A→B→A late supplemental results; keep the
    // next station in a loading state rather than flashing an empty queue.
    loadSequence.current++;
    noticeSequence.current++;
    queueReads.current.clear();
    setQueue(null);
    setOrderContext({});
    previousKitchenOrders.current = null;
    previousQueueReadAt.current = null;
    setTransferNotices([]);
    setNoticeError(false);
    setArrivalNotice(false);
    setLoadError('');
    setRefreshInterrupted(false);
    setLoading(true);
  }, [queueScope]);

  useEffect(() => { void loadStations(); }, [loadStations]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!branchFilter || !canViewKds) return;
    const unsubscribe = subscribePosRealtime({ branchId: branchFilter, onEvent: () => { void load(); }, debounceMs: 100 });
    return unsubscribe;
  }, [branchFilter, canViewKds, load]);

  useEffect(() => {
    if (!branchFilter || !canViewKds) return;
    const refresh = () => { void load(); };
    const id = setInterval(refresh, refreshInterrupted ? 5000 : 30000);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', refresh);
    };
  }, [branchFilter, canViewKds, load, refreshInterrupted]);

  const handleKitchenStatus = async (orderId: string, status: string) => {
    if (!canUpdateKds) {
      setLoadError(userFacingErrorMessage('POS_KDS_UPDATE_REQUIRED', ar ? 'ar' : 'en'));
      return;
    }
    // Prevent duplicate clicks while a status mutation is pending. A read
    // refresh (realtime or timer) cannot change the server's kitchen state.
    if (statusWritesRef.current.has(orderId)) return;
    statusWritesRef.current.add(orderId);
    setPendingStatusWrites(new Set(statusWritesRef.current));
    try {
      await catalog.setKitchenStatus(orderId, status);
      setLoadError('');
      void load();
    } catch (error) {
      setLoadError(userFacingErrorMessage(error, ar ? 'ar' : 'en'));
    } finally {
      statusWritesRef.current.delete(orderId);
      setPendingStatusWrites(new Set(statusWritesRef.current));
    }
  };

  const stationName = (v: string) => {
    const s = stations.find(st => st.code === v);
    if (s) return ar ? s.name_ar : s.name_en;
    return v;
  };

  const fullScreenAction = (
    <button ref={expandButton} type="button" onClick={toggleExpanded} aria-pressed={expanded}
      className="flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-lg border border-ui-border px-2 text-xs font-semibold text-ui-text hover:bg-ui-page-alt sm:px-3">
      {expanded ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
      <span className={expanded ? '' : 'sr-only 2xl:not-sr-only'}>
        {expanded ? (ar ? 'إنهاء ملء الشاشة' : 'Exit full screen') : (ar ? 'ملء الشاشة' : 'Full screen')}
      </span>
    </button>
  );

  const controls = (
    <>
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Select aria-label={ar ? 'محطة المطبخ' : 'Kitchen station'} value={station} onChange={e => setStation(e.target.value)} className="min-w-0 flex-1 sm:w-44 sm:flex-none" disabled={!canViewKds}>
          <option value="">{ar ? 'كل المحطات المسموح بها' : 'All Allowed Stations'}</option>
          {stations.filter(s => s.is_active).map(s => <option key={s.code} value={s.code}>{ar ? s.name_ar : s.name_en}</option>)}
        </Select>
        <Button onClick={() => void load()} variant="outline" disabled={!canViewKds}><RefreshCw className="h-4 w-4" /> {ar ? 'تحديث' : 'Refresh'}</Button>
        <button type="button" data-kds-bell-control disabled={!canViewKds} onClick={() => {
          if (!soundEnabled) {
            setSoundEnabled(true);
            void bell.unlock(true);
          } else if (bell.ready) {
            setSoundEnabled(false);
          } else {
            void bell.preview();
          }
        }} className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm text-ui-muted hover:bg-ui-muted/10 transition"
          aria-label={!soundEnabled ? (ar ? 'تشغيل الصوت' : 'Unmute') : bell.ready ? (ar ? 'كتم الصوت' : 'Mute') : (ar ? 'تفعيل جرس المطبخ' : 'Enable kitchen bell')}>
          {soundEnabled && bell.ready ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
          {soundEnabled && bell.ready ? (ar ? 'الصوت يعمل' : 'Sound enabled') : soundEnabled ? (ar ? 'اضغط لتفعيل جرس المطبخ' : 'Enable kitchen bell') : (ar ? 'الصوت مكتوم' : 'Sound muted')}
        </button>
        {canViewKds && soundEnabled && bell.ready && <button type="button" data-kds-bell-control className="rounded-lg border border-ui-border px-3 py-2 text-xs" onClick={() => void bell.preview()}>{ar ? 'اختبار الجرس' : 'Test kitchen bell'}</button>}
        <span className="whitespace-nowrap text-xs text-ui-muted sm:w-auto sm:text-sm"><span className="me-1 inline-block h-2 w-2 rounded-full bg-ui-success animate-pulse" />{cards.length} {ar ? 'بطاقات نشطة' : 'active tickets'}</span>
      </div>

      <div role="tablist" aria-label={ar ? 'عرض طلبات المطبخ' : 'Kitchen order views'} className="flex shrink-0 gap-2">
        <button
          role="tab"
          aria-selected={view === 'active'}
          onClick={() => setView('active')}
          className="rounded-lg border border-ui-border px-4 py-2 text-sm font-black aria-selected:bg-ui-primary aria-selected:text-white"
        >
          {ar ? 'نشطة' : 'Active'} ({cards.length})
        </button>
        <button
          role="tab"
          aria-selected={view === 'completed'}
          onClick={() => setView('completed')}
          className="rounded-lg border border-ui-border px-4 py-2 text-sm font-black aria-selected:bg-ui-primary aria-selected:text-white"
        >
          {ar ? 'مكتمل' : 'Completed'}
        </button>
      </div>

    </>
  );

  return (
    <DesignSurface testId="kitchen-display" className={expanded ? 'kds-expanded' : undefined}>
      {expanded ? (
        <div className="sticky top-0 z-30 flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-ui-border bg-ui-surface p-2 sm:p-3">
          <h1 className="text-sm font-bold text-ui-text">{ar ? 'شاشة المطبخ' : 'Kitchen Display'}{branchName && <span className="ms-2 font-medium text-ui-muted">{branchName}</span>}</h1>
          <div className="flex flex-wrap items-center gap-2">{fullScreenAction}{controls}</div>
        </div>
      ) : (
        <DesignPageHeader title={ar ? 'شاشة المطبخ' : 'Kitchen Display'}
          subtitle={branchName ? `${ar ? 'الفرع' : 'Branch'}: ${branchName}` : undefined} primaryAction={fullScreenAction} actions={controls} />
      )}

      <div className="space-y-4">
        {canViewKds && arrivalNotice && (
          <section data-testid="kds-new-send-notice" className="flex items-center justify-between gap-3 rounded-xl border border-ui-info/40 bg-ui-info-soft p-3 text-ui-text">
            <p role="status" className="text-sm font-bold">{ar ? 'وصل إرسال جديد للمطبخ' : 'New kitchen send received'}</p>
            <Button variant="outline" size="sm" onClick={() => setArrivalNotice(false)} aria-label={ar ? 'إخفاء إشعار الوصول' : 'Dismiss arrival notice'}>{ar ? 'تم' : 'Dismiss'}</Button>
          </section>
        )}
        {view === 'active' && canViewKds && transferNotices.length > 0 && (
          <section data-testid="kds-transfer-notices" className="rounded-xl border border-ui-info/30 bg-ui-info-soft p-3">
            <h3 className="mb-2 text-xs font-black text-ui-text">
              {ar ? 'تغييرات الطاولات والحسابات — لا تحتاج إعادة تحضير' : 'Table / bill changes — no new cooking needed'}
            </h3>
            <ul className="space-y-1">
              {transferNotices.slice(0,8).map(notice => (
                <li key={`${notice.event_id}:${notice.product_name}:${notice.station}`}
                    className="text-xs font-semibold text-ui-text">
                  {ar
                    ? `${notice.product_name} ×${notice.quantity}: ${notice.split_bill ? 'فصل حساب' : 'نقل'} من ${notice.source_table || '—'} إلى ${notice.target_table || '—'} (${notice.target_order_number || '—'})`
                    : `${notice.product_name} ×${notice.quantity}: ${notice.split_bill ? 'separate bill' : 'moved'} from ${notice.source_table || '—'} to ${notice.target_table || '—'} (${notice.target_order_number || '—'})`}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-ui-subtle">
              {ar ? 'تغيير مكان التقديم أو الحساب لا ينشئ تذكرة طبخ جديدة.' : 'Changing seating or bill ownership does not create a new kitchen ticket.'}
            </p>
          </section>
        )}
        {view === 'active' && noticeError && canViewKds && (
          <p role="status" className="text-xs text-ui-warning">
            {ar ? 'تعذر تحديث إشعارات النقل؛ الطلبات الأصلية ما زالت ظاهرة.' : 'Transfer notices could not refresh; original kitchen tickets remain visible.'}
          </p>
        )}

        {view === 'completed' && branchFilter && canViewKds && (
          <KitchenCompletedHistory key={`${branchFilter}:${station}`} branchId={branchFilter} station={station} ar={ar} />
        )}

        {refreshInterrupted && (
          <p role="status" className="text-xs text-ui-muted">
            {ar ? 'توقف التحديث مؤقتًا، جارٍ إعادة الاتصال تلقائيًا…' : 'Updates paused. Reconnecting automatically…'}
          </p>
        )}
        {loadError && (
          <div data-testid="kds-load-error" className="flex flex-col gap-3 rounded-2xl border border-ui-danger/30 bg-ui-danger/10 p-4 text-ui-danger sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="min-w-0">
                <p className="font-bold">{ar ? 'تعذر تحديث شاشة المطبخ' : 'Kitchen display could not refresh'}</p>
                <p className="break-words text-xs opacity-80">{loadError}</p>
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={!canViewKds || loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> {ar ? 'إعادة المحاولة' : 'Retry'}
            </Button>
          </div>
        )}

        {view === 'active' && (loading || !visibleQueue) && !items.length && !loadError && !refreshInterrupted && <div role="status" aria-label={ar ? 'جارٍ تحميل طلبات المطبخ' : 'Loading kitchen orders'} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => <div key={index} aria-hidden="true" className="h-32 motion-safe:animate-pulse rounded-2xl border border-ui-border bg-ui-surface p-4">
            <div className="mb-4 h-4 w-1/2 rounded bg-ui-page-alt" /><div className="h-3 w-3/4 rounded bg-ui-page-alt" />
          </div>)}
        </div>}

        {view === 'active' && items.length > 0 && <WorkspaceScrollRow className="workspace-kitchen-cards premier-motion-stagger">
          {cards.map(item => {
            const context = orderContext[item.order_id];
            const tableLabel = context?.table_name || (item.table_number ? String(item.table_number).padStart(2, '0') : null);
            return (
            <div key={item.key} data-testid="kds-send-card" className={`rounded-2xl border bg-ui-surface p-3 sm:p-4 shadow-ui-sm premier-interactive-card premier-motion-fade-up transition-all ${item.kitchen_status === 'cooking' ? 'border-ui-warning/40 ring-1 ring-ui-warning' : item.kitchen_status === 'ready' ? 'border-ui-success/40 ring-1 ring-ui-success' : 'border-ui-border'}`}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span className="font-black text-ui-text text-base sm:text-lg">#{item.order_number}</span>
                  {orderTypeBadge(context?.order_type, ar)}
                  {item.later && <span className="rounded-full bg-ui-warning-soft px-2 py-0.5 text-xs font-bold text-ui-warning">
                    {ar ? 'إرسال لاحق' : 'Later send'}
                  </span>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {statusBadge(item.kitchen_status, ar)}
                  <span className={`text-xs sm:text-sm ${elapsedColor(item.elapsed_seconds)}`}>{formatElapsed(item.elapsed_seconds)}</span>
                  {item.elapsed_seconds >= 2400 && <span data-testid="kds-overdue" className="rounded-full bg-ui-warning-soft px-2 py-0.5 text-[11px] font-bold text-ui-warning">{ar ? 'متأخر' : 'Overdue'}</span>}
                </div>
              </div>
              <div className="flex items-center gap-2 mb-3 text-xs sm:text-sm text-ui-muted flex-wrap">
                <span className="rounded bg-ui-primary-soft px-2 py-0.5 text-ui-primary font-semibold">{ar ? 'المحطة' : 'Station'}: {stationName(item.station)}</span>
                {tableLabel && (
                  <span data-testid="kds-table-name" className="inline-flex items-center gap-1 font-black text-ui-text">
                    <UtensilsCrossed className="h-3.5 w-3.5" />
                    {ar ? 'الطاولة:' : 'Table:'} {tableLabel}
                  </span>
                )}
                {context?.operator_name && (
                  <span data-testid="kds-operator-name" className="inline-flex items-center gap-1 font-black text-ui-text">
                    <User className="h-3.5 w-3.5" />
                    {ar ? 'المستخدم:' : 'User:'} {context.operator_name}
                  </span>
                )}
                {item.guest_count && <span>{ar ? 'ضيوف' : 'G'}: {item.guest_count}</span>}
              </div>
              <ul className="space-y-1.5 mb-3">
                {item.items.map((it, idx) => {
                  const mods = modifierText(it.modifiers, ar);
                  return (
                    <li key={idx} className="rounded-lg bg-ui-page-alt px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="min-w-0 break-words text-ui-text font-bold">{it.product_name}</span>
                        </div>
                        <span className="shrink-0 rounded-md bg-ui-surface px-1.5 py-0.5 text-ui-text font-black text-sm border border-ui-border">×{it.quantity}</span>
                      </div>
                      {mods && <div data-testid="kds-item-modifiers" className="mt-1 break-words text-[11px] font-semibold text-ui-primary sm:text-xs">{mods}</div>}
                      {it.notes && <div data-testid="kds-item-note" className="mt-1 break-words text-[11px] font-bold text-ui-danger sm:text-xs">{ar ? 'ملاحظة' : 'Note'}: {it.notes}</div>}
                    </li>
                  );
                })}
              </ul>
              {item.notes && <div className="text-xs text-ui-muted italic border-t border-ui-border pt-2 mb-3 break-words">{item.notes}</div>}

              {canUpdateKds && item.latest && <div className="flex gap-2 border-t border-ui-border pt-3">
                {item.kitchen_status === 'sent' && <button disabled={pendingStatusWrites.has(item.order_id)} onClick={() => void handleKitchenStatus(item.order_id, 'cooking')} className="flex-1 flex items-center justify-center gap-2 rounded-xl disabled:opacity-50 bg-ui-warning text-ui-warning-fg py-2.5 px-3 text-sm font-bold active:scale-95 transition-colors min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-ring"><ChefHat className="h-5 w-5" /> {ar ? 'بدء التحضير' : 'Start Cooking'}</button>}
                {item.kitchen_status === 'cooking' && <button disabled={pendingStatusWrites.has(item.order_id)} onClick={() => void handleKitchenStatus(item.order_id, 'ready')} className="flex-1 flex items-center justify-center gap-2 rounded-xl disabled:opacity-50 bg-ui-success text-ui-success-fg py-2.5 px-3 text-sm font-bold active:scale-95 transition-colors min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-ring"><CheckCircle2 className="h-5 w-5" /> {ar ? 'جاهز للتقديم' : 'Mark Ready'}</button>}
                {item.kitchen_status === 'ready' && <button disabled={pendingStatusWrites.has(item.order_id)} onClick={() => void handleKitchenStatus(item.order_id, 'served')} className="flex-1 flex items-center justify-center gap-2 rounded-xl disabled:opacity-50 bg-ui-info text-white py-2.5 px-3 text-sm font-bold active:scale-95 transition-all min-h-11"><UtensilsCrossed className="h-5 w-5" /> {ar ? 'مكتمل' : 'Completed'}</button>}
              </div>}
            </div>
            );
          })}
        </WorkspaceScrollRow>}

        {view === 'active' && visibleQueue && !loading && !items.length && !loadError && !refreshInterrupted && <div className="text-center py-16 text-ui-muted"><ChefHat className="h-12 w-12 mx-auto mb-3 opacity-30" /><div className="text-lg">{ar ? 'لا توجد طلبات نشطة ضمن المحطات المسموح بها' : 'No active orders in your allowed stations'}</div></div>}
      </div>
    </DesignSurface>
  );
}
