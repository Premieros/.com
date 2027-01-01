import { customerItemKey, customerModifierText } from './customerModifiers';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCan } from '@/lib/permissions';
import { qr } from '@/api/domains/qr';
import type { QrTable, ServiceCall } from './service';
import { qrDecide, qrError, qrInbox, type QrRequest } from './service';
import { BellRing, Volume2, X } from 'lucide-react';
import { useQrNotificationTone } from './useQrNotificationTone';

function staffInboxError(error: unknown, ar: boolean) {
  if (ar) return qrError(error);
  const code = typeof error === 'object' && error && 'message' in error ? String(error.message) : '';
  if (code.includes('QR_PERMISSION_DENIED')) return 'You do not have permission to review this request.';
  if (code.includes('QR_PHOTO_REVIEW_REQUIRED')) return 'Verify the table photo before accepting this order.';
  if (code.includes('QR_TABLE_BUSY') || code.includes('QR_TABLE_INVALID')) return 'Choose an available table in this branch.';
  if (code.includes('QR_REQUEST_EXPIRED') || code.includes('QR_TABLE_SESSION_CHANGED')) return 'Reject this request and ask the guest to place it again.';
  if (code.includes('QR_ORDER_OPERATOR_REQUIRED')) return 'The employee handling the table order must accept this request.';
  return 'Could not process the request. Try again.';
}

function orderTypeLabel(type: string | undefined, ar: boolean) {
  if (type === 'pickup') return ar ? 'استلام من المطعم' : 'Pickup';
  if (type === 'delivery') return ar ? 'توصيل' : 'Delivery';
  return ar ? 'داخل المطعم' : 'Dine in';
}

export function QrInbox({ branchId, readOnly = false, header = false, navigationBlocked = false, workspaceTableId, workspaceOrderId, lang = 'ar' }: { branchId: string; readOnly?: boolean; header?: boolean; navigationBlocked?: boolean; workspaceTableId?: string | null; workspaceOrderId?: string | null; lang?: 'ar' | 'en' }) {
  const ar = lang === 'ar';
  const tr = (arabic: string, english: string) => ar ? arabic : english;
  const can = useCan();
  const navigate = useNavigate();
  const [requests, setRequests] = useState<QrRequest[]>([]);
  const [calls, setCalls] = useState<ServiceCall[]>([]);
  const [failure, setError] = useState<{ cause: unknown } | null>(null);
  const error = failure ? staffInboxError(failure.cause, ar) : '';
  const [feedsUnavailable, setFeedsUnavailable] = useState({ orders: false, calls: false, routing: false });
  const [busy, setBusy] = useState(false);
  const [photos, setPhotos] = useState<Record<string,string>>({});
  const [verified, setVerified] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [tables, setTables] = useState<QrTable[]>([]);
  const [canReview, setCanReview] = useState(false);
  const [acceptedOrder, setAcceptedOrder] = useState<string | null>(null);
  const version = useRef(0);
  const tone = useQrNotificationTone(requests.length + calls.length, header && canReview);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const scope = useRef(branchId); scope.current = branchId;
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    version.current++;
    setRequests([]); setCalls([]); setError(null); setFeedsUnavailable({ orders: false, calls: false, routing: false }); setOpen(false); setTables([]); setAssignments({}); setCanReview(false); setAcceptedOrder(null);
    if (!branchId || !can('pos.view')) return;
    async function poll() {
      const snapshot = version.current;
      const isCurrent = () => alive && scope.current === branchId && snapshot === version.current;
      async function updateFeed<T>(
        key: 'orders' | 'calls' | 'routing',
        read: () => PromiseLike<T>,
        accept: (result: T) => void,
        unavailable: () => void,
      ) {
        try {
          const result = await read();
          if (!isCurrent()) return;
          accept(result);
          setFeedsUnavailable(previous => ({ ...previous, [key]: false }));
        } catch {
          if (!isCurrent()) return;
          unavailable();
          setFeedsUnavailable(previous => ({ ...previous, [key]: true }));
        }
      }
      await Promise.all([
        updateFeed('orders', () => qrInbox(branchId), setRequests, () => setRequests([])),
        updateFeed('calls', () => qr.calls({ p_branch: branchId }), result => {
          if (result.error) throw result.error;
          setCalls((result.data || []).filter(call => call.status === 'open'));
        }, () => setCalls([])),
        updateFeed('routing', () => qr.routing({ p_branch: branchId }), result => {
          if (result.error) throw result.error;
          setTables(result.data?.tables || []);
          setCanReview(!!result.data?.can_review);
        }, () => { setTables([]); setCanReview(false); }),
      ]);
      if (alive) timer = setTimeout(() => void poll(), 5000);
    }
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [branchId, can]);
  async function decide(request: QrRequest, accept: boolean) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    const branch = branchId;
    try {
      const result = await qrDecide(request.id, accept, request.order_type && request.order_type !== 'dine_in' ? undefined : assignments[request.id] || request.own_active_table_id || request.table_id || undefined);
      if (!mounted.current || scope.current !== branch) return;
      version.current++;
      setRequests(rows => rows.filter(r => r.id !== request.id)); setError(null);
      if (result.order_id) {
        if (header) setAcceptedOrder(result.order_id);
        else navigate(`/pos/${result.order_id}`, { state: { branchId: branch } });
      }
    } catch (failure) { if (mounted.current && scope.current === branch) setError({ cause: failure }); }
    finally { lock.current = false; setBusy(false); }
  }
  async function inspectPhoto(r: QrRequest, verify = false) {
    if (lock.current || !r.visit_id) return;
    lock.current = true; setBusy(true); const branch = branchId;
    try { const result = await qr.photo({ p_visit: r.visit_id, p_verify: verify }); if (result.error) throw result.error;
      if (mounted.current && scope.current === branch) { if (result.data) setPhotos(p => ({ ...p, [r.id]: result.data! })); if (verify) setVerified(v => [...v,r.id]); setError(null); }
    } catch (failure) { if (mounted.current && scope.current === branch) setError({ cause: failure }); }
    finally { lock.current = false; setBusy(false); }
  }
  function unsafeWorkspace(r: QrRequest) { return header && navigationBlocked && (!!r.own_active_order_id && workspaceOrderId === r.own_active_order_id || (!r.order_type || r.order_type === 'dine_in') && !!workspaceTableId && workspaceTableId === (assignments[r.id] || r.own_active_table_id || r.table_id)); }
  async function handleService(id: string, status: string) {
    if (lock.current) return;
    lock.current = true; setBusy(true); const branch = branchId;
    try {
      const { error: failure } = await qr.handleCall({ p_id: id, p_status: status });
      if (failure) throw failure;
      if (!mounted.current || scope.current !== branch) return;
      version.current++;
      setCalls(rows => rows.filter(r => r.id !== id)); setError(null);
    } catch (failure) { if (mounted.current && scope.current === branch) setError({ cause: failure }); }
    finally { lock.current = false; setBusy(false); }
  }
  const latestRequest = requests.length ? requests[requests.length - 1] : null;
  const latestCall = calls.length ? calls[calls.length - 1] : null;
  const noticeSummary = latestRequest
    ? `${latestRequest.customer_name || tr('ضيف', 'Guest')} · ${orderTypeLabel(latestRequest.order_type, ar)}${(!latestRequest.order_type || latestRequest.order_type === 'dine_in') && latestRequest.table_name ? ` · ${tr('طاولة', 'Table')} ${latestRequest.table_name}` : ''}`
    : latestCall
      ? `${latestCall.customer_name || tr('ضيف', 'Guest')} · ${latestCall.kind === 'check' ? tr('شيك', 'Bill') : tr('خدمة', 'Service')} · ${tr('طاولة', 'Table')} ${latestCall.table_name || '—'}`
      : '';
  if (!branchId || !can('pos.view')) return null;
  return <section dir={ar ? 'rtl' : 'ltr'} className={header ? 'relative shrink-0' : 'shrink-0 rounded border border-ui-border bg-ui-surface p-3'} data-testid={header ? 'pos-customer-orders' : undefined}>
    <button onClick={() => { setOpen(v => !v); if (header && !tone.ready) void tone.unlock(); }} aria-label={header ? `${lang === 'ar' ? 'طلبات العملاء الجديدة' : 'New customer orders'}: ${requests.length + calls.length}` : undefined} aria-expanded={open} className={header ? 'flex min-h-10 items-center gap-1.5 rounded-xl border border-orange-400/50 bg-orange-500/10 px-2 text-sm font-semibold text-ui-text' : 'font-bold'}>
      {header ? <><BellRing size={17} /><span className="hidden sm:inline">{lang === 'ar' ? 'طلبات العملاء' : 'Customer orders'}</span>{noticeSummary && <span title={noticeSummary}
        className="hidden max-w-44 truncate border-s border-orange-400/40 ps-2 text-[10px] font-semibold xl:inline">{noticeSummary}</span>}</> : tr('طلبات QR · ', 'QR orders · ')}
      <span role="status" aria-live="polite">{header ? requests.length + calls.length : tr(`${requests.length} طلبات · ${calls.length} شيك وخدمة`, `${requests.length} orders · ${calls.length} service requests`)}</span>
    </button>
    {error && !open && <span className="text-xs text-ui-danger" role="alert">{tr('تعذر تحديث الطلبات', 'Could not refresh orders')}</span>}
    {open && <div dir={ar ? 'rtl' : 'ltr'} lang={lang} role={header ? 'dialog' : undefined} aria-label={header ? tr('طلبات العملاء والخدمة', 'Customer orders and service requests') : undefined} className={header ? 'fixed inset-x-2 top-16 z-[70] max-h-[80dvh] overflow-auto rounded-2xl border border-ui-border bg-ui-surface p-4 text-ui-text shadow-ui-xl sm:absolute sm:inset-x-auto sm:start-0 sm:top-12 sm:w-[440px]' : 'max-h-72 overflow-auto'}>
      {header && <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-bold">{tr('الإشعارات الجديدة فقط', 'New notifications')}</h2>
        <button aria-label={tr('إغلاق طلبات العملاء', 'Close customer orders')} onClick={() => setOpen(false)}><X size={20} /></button>
      </div>}
      {can('customers.view') && <button type="button" onClick={() => { setOpen(false); navigate('/customers'); }}
        className="mb-3 rounded-lg border border-ui-border px-3 py-2 text-xs font-semibold text-ui-primary">
        {tr('سجل طلبات العملاء وتقييماتهم ← صفحة العملاء', 'Customer order history and reviews')}
      </button>}
      {header && !tone.ready && canReview && <button className="mb-3 flex items-center gap-2 rounded border p-2 text-sm" onClick={() => void tone.unlock()}><Volume2 size={17} />{tr('تفعيل صوت التنبيه المتكرر', 'Enable repeating alerts')}</button>}
      {header && tone.ready && <p className="mb-2 text-xs text-ui-subtle">{tr('صوت التنبيه مفعّل · يتكرر حتى معالجة الطلبات الجديدة', 'Alerts repeat until new requests are handled')}</p>}
      {error && <p role="alert" className="text-ui-danger">{error}</p>}
      {feedsUnavailable.orders && <p role="alert" className="text-ui-warning">{tr('تعذر تحديث طلبات العملاء.', 'Could not refresh customer orders.')}</p>}
      {feedsUnavailable.calls && <p role="alert" className="text-ui-warning">{tr('نداءات الخدمة غير متاحة مؤقتًا.', 'Service calls are temporarily unavailable.')}</p>}
      {feedsUnavailable.routing && <p role="alert" className="text-ui-warning">{tr('قبول الطلبات متوقف مؤقتًا حتى تعود بيانات الطاولات والصلاحيات.', 'Order acceptance is temporarily unavailable until table and permission data returns.')}</p>}
      {acceptedOrder && <div className="my-3 rounded border border-green-500/40 p-3"><p>{tr('تم قبول طلب العميل.', 'Customer order accepted.')}</p>{navigationBlocked && <p className="my-2 text-sm">{tr('احفظ أو علّق الفاتورة الحالية قبل فتح حساب العميل.', 'Save or hold the current order before opening the customer order.')}</p>}<button disabled={navigationBlocked} className="rounded border p-2 disabled:opacity-50" onClick={() => navigate(`/pos/${acceptedOrder}`, { state: { branchId } })}>{tr('فتح حساب العميل المقبول', 'Open accepted order')}</button></div>}
      {!requests.length && !calls.length && !feedsUnavailable.orders && !feedsUnavailable.calls && <p className="my-3 text-sm text-ui-subtle">{tr('لا توجد طلبات جديدة بانتظار المعالجة.', 'No new requests to review.')}</p>}
      {calls.map(c => <article key={c.id} className="my-3 rounded border border-orange-300 bg-orange-50 p-3 text-slate-900">
        <h3 className="font-bold">{c.customer_name || tr('ضيف', 'Guest')} · {c.kind === 'check' ? tr('شيك', 'Bill request') : tr('خدمة', 'Service request')} · {tr('الطاولة', 'Table')}: {c.table_name || '—'}</h3>
        <p>{c.note}</p>
        <p className="text-sm">{c.status === 'acknowledged' ? tr('تم إبلاغ العميل باستلام الطلب', 'Customer notified') : tr('طلب جديد من العميل', 'New customer request')}</p>
        {!readOnly && c.kind === 'check' && c.order_id && <button disabled={navigationBlocked} className="my-2 rounded border px-3 py-2 disabled:opacity-50" onClick={() => navigate(`/pos/${c.order_id}`, { state: { branchId } })}>{tr('فتح الحساب لطباعة الشيك', 'Open order to print the bill')}</button>}
        {canReview && <div className="mt-2 flex gap-4">{c.status === 'open' && <button disabled={busy} className="rounded border px-3 py-2" onClick={() => void handleService(c.id, 'acknowledged')}>{tr('استلام طلب الخدمة', 'Acknowledge request')}</button>}
          <button disabled={busy} className="rounded bg-orange-700 px-3 py-2 text-white" onClick={() => void handleService(c.id, 'done')}>{tr('تم تنفيذ الطلب', 'Mark as handled')}</button></div>}
      </article>)}
      {readOnly && <p>{tr('افتح شاشة الطاولات لقبول الطلبات بعد حفظ طلبك الحالي.', 'Save your current order, then open Tables to accept requests.')}</p>}
      {requests.map(r => <article key={r.id} className="my-3 rounded border p-3">
        <h3 className="font-bold">{r.customer_name || tr('ضيف', 'Guest')} · {orderTypeLabel(r.order_type, ar)}{(!r.order_type || r.order_type === 'dine_in') && ` · الطاولة: ${r.table_name || tr('غير محددة', 'Unassigned')}`}</h3>
        <p className="text-xs text-ui-muted">{new Date(r.created_at).toLocaleTimeString(ar ? 'ar-EG' : 'en-GB')}</p>
        <p className="my-2 text-sm">{r.customer_name} {r.customer_phone && <span dir="ltr">{r.customer_phone}</span>}</p>{r.delivery_address && <p className="my-2 text-sm">{tr('العنوان', 'Address')}: {r.delivery_address}</p>}
        {r.has_photo && <div className="my-2"><button className="rounded border p-2" disabled={busy} onClick={() => void inspectPhoto(r)}>{tr('عرض صورة رقم الطاولة', 'View table number photo')}</button>{photos[r.id] && <><img className="my-2 max-h-64 w-full rounded object-contain" src={photos[r.id]} alt={tr('صورة رقم طاولة العميل', 'Customer table number photo')} />{canReview && !r.photo_verified && !verified.includes(r.id) && <button className="rounded border p-2" disabled={busy} onClick={() => void inspectPhoto(r,true)}>{tr('تأكيد صورة الطاولة', 'Verify table photo')}</button>}</>}{(r.photo_verified || verified.includes(r.id)) && <p className="text-sm text-green-700">{tr('تم تأكيد الصورة', 'Photo verified')}</p>}</div>}
        <ul>{r.items.map(i => <li key={customerItemKey(i)}>{i.quantity} × {i.name} · {Number(i.price).toFixed(2)} {i.notes && `— ${i.notes}`}{customerModifierText(i,false) && <small className="block text-ui-subtle">{customerModifierText(i,false)}</small>}</li>)}</ul>
        {unsafeWorkspace(r) && <p className="my-2 text-sm text-ui-warning">{tr('احفظ أو علّق فاتورة هذه الطاولة أولًا قبل إضافة طلب العميل إليها.', 'Save or hold this table’s current order before adding the customer order.')}</p>}
        {!readOnly && can('pos.order.edit') && canReview && <>{(!r.order_type || r.order_type === 'dine_in') && <label className="my-3 block">{tr('الطاولة المعتمدة', 'Assigned table')} <select aria-label={`${tr('الطاولة المعتمدة', 'Assigned table')} ${r.table_name || ''}`.trim()} className="rounded border bg-ui-surface p-2" disabled={busy} value={assignments[r.id] || r.own_active_table_id || r.table_id || ''} onChange={e => setAssignments(a => ({ ...a, [r.id]: e.target.value }))}>
          {tables.map(t => <option key={t.id} value={t.id} disabled={(t.busy && t.id !== r.own_active_table_id) || (!!r.own_active_table_id && t.id !== r.own_active_table_id)}>{t.name}{t.id === r.own_active_table_id ? tr(' · حساب العميل الحالي', ' · Current customer order') : t.busy ? tr(' · مشغولة — اختر بديلًا', ' · Occupied, choose another table') : ''}</option>)}
        </select></label>}<div className="mt-2 flex gap-4">
          <button disabled={busy || unsafeWorkspace(r) || (!!r.has_photo && !r.photo_verified && !verified.includes(r.id)) || ((!r.order_type || r.order_type === 'dine_in') && !tables.some(t => t.id === (assignments[r.id] || r.own_active_table_id || r.table_id) && (!t.busy || t.id === r.own_active_table_id)))} className="rounded bg-ui-primary px-4 py-2 text-white" onClick={() => void decide(r, true)}>{header ? tr('قبول طلب العميل', 'Accept customer order') : tr('قبول وفتح الفاتورة', 'Accept and open order')}</button>
          <button disabled={busy} onClick={() => void decide(r, false)}>{tr('رفض', 'Reject')}</button>
        </div></>}
        {!readOnly && !canReview && <p className="mt-2 text-sm text-ui-subtle">{tr('بانتظار اعتماد الموظف المخوّل لهذا الفرع.', 'Awaiting approval from an authorized employee at this branch.')}</p>}
      </article>)}
    </div>}
  </section>;
}
