import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCan } from '@/lib/permissions';
import { qr } from '@/api/domains/qr';
import type { QrTable, ServiceCall } from './service';
import { qrDecide, qrError, qrInbox, type QrRequest } from './service';
import { BellRing, Volume2, X } from 'lucide-react';
import { useQrNotificationTone } from './useQrNotificationTone';

function orderTypeLabel(type?: string) {
  if (type === 'pickup') return 'استلام من المطعم';
  return type === 'delivery' ? 'توصيل' : 'داخل المطعم';
}

export function QrInbox({ branchId, readOnly = false, header = false, navigationBlocked = false, workspaceTableId, workspaceOrderId, lang = 'ar' }: { branchId: string; readOnly?: boolean; header?: boolean; navigationBlocked?: boolean; workspaceTableId?: string | null; workspaceOrderId?: string | null; lang?: 'ar' | 'en' }) {
  const can = useCan();
  const navigate = useNavigate();
  const [requests, setRequests] = useState<QrRequest[]>([]);
  const [calls, setCalls] = useState<ServiceCall[]>([]);
  const [error, setError] = useState('');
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
    setRequests([]); setCalls([]); setError(''); setOpen(false); setTables([]); setAssignments({}); setCanReview(false); setAcceptedOrder(null);
    if (!branchId || !can('pos.view')) return;
    async function poll() {
      const snapshot = version.current;
      try {
        const [rows, routing, service] = await Promise.all([qrInbox(branchId), qr.routing({ p_branch: branchId }), qr.calls({ p_branch: branchId })]);
        if (routing.error || service.error) throw routing.error || service.error;
        if (alive && snapshot === version.current) { setRequests(rows); setCalls((service.data || []).filter(call => call.status === 'open')); setTables(routing.data?.tables || []); setCanReview(!!routing.data?.can_review); setError(''); }
      }
      catch (failure) { if (alive) setError(qrError(failure)); }
      finally { if (alive) timer = setTimeout(() => void poll(), 5000); }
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
      setRequests(rows => rows.filter(r => r.id !== request.id)); setError('');
      if (result.order_id) {
        if (header) setAcceptedOrder(result.order_id);
        else navigate(`/pos/${result.order_id}`, { state: { branchId: branch } });
      }
    } catch (failure) { if (mounted.current && scope.current === branch) setError(qrError(failure)); }
    finally { lock.current = false; setBusy(false); }
  }
  async function inspectPhoto(r: QrRequest, verify = false) {
    if (lock.current || !r.visit_id) return;
    lock.current = true; setBusy(true); const branch = branchId;
    try { const result = await qr.photo({ p_visit: r.visit_id, p_verify: verify }); if (result.error) throw result.error;
      if (mounted.current && scope.current === branch) { if (result.data) setPhotos(p => ({ ...p, [r.id]: result.data! })); if (verify) setVerified(v => [...v,r.id]); setError(''); }
    } catch (failure) { if (mounted.current && scope.current === branch) setError(qrError(failure)); }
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
      setCalls(rows => rows.filter(r => r.id !== id)); setError('');
    } catch (failure) { if (mounted.current && scope.current === branch) setError(qrError(failure)); }
    finally { lock.current = false; setBusy(false); }
  }
  const latestRequest = requests.length ? requests[requests.length - 1] : null;
  const latestCall = calls.length ? calls[calls.length - 1] : null;
  const noticeSummary = latestRequest
    ? `${latestRequest.customer_name || 'ضيف'} · ${orderTypeLabel(latestRequest.order_type)}${(!latestRequest.order_type || latestRequest.order_type === 'dine_in') && latestRequest.table_name ? ` · طاولة ${latestRequest.table_name}` : ''}`
    : latestCall
      ? `${latestCall.customer_name || 'ضيف'} · ${latestCall.kind === 'check' ? 'شيك' : 'خدمة'} · طاولة ${latestCall.table_name || '—'}`
      : '';
  if (!branchId || !can('pos.view')) return null;
  return <section dir={lang === 'ar' ? 'rtl' : 'ltr'} className={header ? 'relative shrink-0' : 'shrink-0 rounded border border-ui-border bg-ui-surface p-3'} data-testid={header ? 'pos-customer-orders' : undefined}>
    <button onClick={() => { setOpen(v => !v); if (header && !tone.ready) void tone.unlock(); }} aria-label={header ? `${lang === 'ar' ? 'طلبات العملاء الجديدة' : 'New customer orders'}: ${requests.length + calls.length}` : undefined} aria-expanded={open} className={header ? 'flex min-h-10 items-center gap-1.5 rounded-xl border border-orange-400/50 bg-orange-500/10 px-2 text-sm font-semibold text-ui-text' : 'font-bold'}>
      {header ? <><BellRing size={17} /><span className="hidden sm:inline">{lang === 'ar' ? 'طلبات العملاء' : 'Customer orders'}</span>{noticeSummary && <span dir="rtl" title={noticeSummary}
        className="hidden max-w-44 truncate border-s border-orange-400/40 ps-2 text-[10px] font-semibold xl:inline">{noticeSummary}</span>}</> : 'طلبات QR · '}
      <span role="status" aria-live="polite">{header ? requests.length + calls.length : `${requests.length} طلبات · ${calls.length} شيك وخدمة`}</span>
    </button>
    {error && !open && <span className="text-xs text-ui-danger" role="alert">تعذر تحديث الطلبات</span>}
    {open && <div dir="rtl" lang="ar" role={header ? 'dialog' : undefined} aria-label={header ? 'طلبات العملاء والخدمة' : undefined} className={header ? 'fixed inset-x-2 top-16 z-[70] max-h-[80dvh] overflow-auto rounded-2xl border border-ui-border bg-ui-surface p-4 text-ui-text shadow-ui-xl sm:absolute sm:inset-x-auto sm:start-0 sm:top-12 sm:w-[440px]' : 'max-h-72 overflow-auto'}>
      {header && <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-bold">الإشعارات الجديدة فقط</h2>
        <button aria-label="إغلاق طلبات العملاء" onClick={() => setOpen(false)}><X size={20} /></button>
      </div>}
      {can('customers.view') && <button type="button" onClick={() => { setOpen(false); navigate('/customers'); }}
        className="mb-3 rounded-lg border border-ui-border px-3 py-2 text-xs font-semibold text-ui-primary">
        سجل طلبات العملاء وتقييماتهم ← صفحة العملاء
      </button>}
      {header && !tone.ready && canReview && <button className="mb-3 flex items-center gap-2 rounded border p-2 text-sm" onClick={() => void tone.unlock()}><Volume2 size={17} />تفعيل صوت التنبيه المتكرر</button>}
      {header && tone.ready && <p className="mb-2 text-xs text-ui-subtle">صوت التنبيه مفعّل · يتكرر حتى معالجة الطلبات الجديدة</p>}
      {error && <p role="alert" className="text-ui-danger">{error}</p>}
      {acceptedOrder && <div className="my-3 rounded border border-green-500/40 p-3"><p>تم قبول طلب العميل.</p>{navigationBlocked && <p className="my-2 text-sm">احفظ أو علّق الفاتورة الحالية قبل فتح حساب العميل.</p>}<button disabled={navigationBlocked} className="rounded border p-2 disabled:opacity-50" onClick={() => navigate(`/pos/${acceptedOrder}`, { state: { branchId } })}>فتح حساب العميل المقبول</button></div>}
      {!requests.length && !calls.length && <p className="my-3 text-sm text-ui-subtle">لا توجد طلبات جديدة بانتظار المعالجة.</p>}
      {calls.map(c => <article key={c.id} className="my-3 rounded border border-orange-300 bg-orange-50 p-3 text-slate-900">
        <h3 className="font-bold">{c.customer_name || 'ضيف'} · {c.kind === 'check' ? 'نوع الطلب: شيك' : 'نوع الطلب: خدمة'} · الطاولة: {c.table_name || '—'}</h3>
        <p>{c.note}</p>
        <p className="text-sm">{c.status === 'acknowledged' ? 'تم إبلاغ العميل باستلام الطلب' : 'طلب جديد من العميل'}</p>
        {!readOnly && c.kind === 'check' && c.order_id && <button disabled={navigationBlocked} className="my-2 rounded border px-3 py-2 disabled:opacity-50" onClick={() => navigate(`/pos/${c.order_id}`, { state: { branchId } })}>فتح الحساب لطباعة الشيك</button>}
        {canReview && <div className="mt-2 flex gap-4">{c.status === 'open' && <button disabled={busy} className="rounded border px-3 py-2" onClick={() => void handleService(c.id, 'acknowledged')}>استلام طلب الخدمة</button>}
          <button disabled={busy} className="rounded bg-orange-700 px-3 py-2 text-white" onClick={() => void handleService(c.id, 'done')}>تم تنفيذ الطلب</button></div>}
      </article>)}
      {readOnly && <p>افتح شاشة الطاولات لقبول الطلبات بعد حفظ طلبك الحالي.</p>}
      {requests.map(r => <article key={r.id} className="my-3 rounded border p-3">
        <h3 className="font-bold">{r.customer_name || 'ضيف'} · {orderTypeLabel(r.order_type)}{(!r.order_type || r.order_type === 'dine_in') && ` · الطاولة: ${r.table_name || 'غير محددة'}`}</h3>
        <p className="text-xs text-ui-muted">{new Date(r.created_at).toLocaleTimeString()}</p>
        <p className="my-2 text-sm">{r.customer_name} {r.customer_phone && <span dir="ltr">{r.customer_phone}</span>}</p>{r.delivery_address && <p className="my-2 text-sm">العنوان: {r.delivery_address}</p>}
        {r.has_photo && <div className="my-2"><button className="rounded border p-2" disabled={busy} onClick={() => void inspectPhoto(r)}>عرض صورة رقم الطاولة</button>{photos[r.id] && <><img className="my-2 max-h-64 w-full rounded object-contain" src={photos[r.id]} alt="صورة رقم طاولة العميل" />{canReview && !r.photo_verified && !verified.includes(r.id) && <button className="rounded border p-2" disabled={busy} onClick={() => void inspectPhoto(r,true)}>تأكيد صورة الطاولة</button>}</>}{(r.photo_verified || verified.includes(r.id)) && <p className="text-sm text-green-700">تم تأكيد الصورة</p>}</div>}
        <ul>{r.items.map(i => <li key={i.product_id}>{i.quantity} × {i.name} · {Number(i.price).toFixed(2)} {i.notes && `— ${i.notes}`}</li>)}</ul>
        {unsafeWorkspace(r) && <p className="my-2 text-sm text-ui-warning">احفظ أو علّق فاتورة هذه الطاولة أولًا قبل إضافة طلب العميل إليها.</p>}
        {!readOnly && can('pos.order.edit') && canReview && <>{(!r.order_type || r.order_type === 'dine_in') && <label className="my-3 block">الطاولة المعتمدة <select aria-label={`الطاولة المعتمدة ${r.table_name}`} className="rounded border bg-ui-surface p-2" disabled={busy} value={assignments[r.id] || r.own_active_table_id || r.table_id || ''} onChange={e => setAssignments(a => ({ ...a, [r.id]: e.target.value }))}>
          {tables.map(t => <option key={t.id} value={t.id} disabled={(t.busy && t.id !== r.own_active_table_id) || (!!r.own_active_table_id && t.id !== r.own_active_table_id)}>{t.name}{t.id === r.own_active_table_id ? ' · حساب العميل الحالي' : t.busy ? ' · مشغولة — اختر بديلًا' : ''}</option>)}
        </select></label>}<div className="mt-2 flex gap-4">
          <button disabled={busy || unsafeWorkspace(r) || (!!r.has_photo && !r.photo_verified && !verified.includes(r.id)) || ((!r.order_type || r.order_type === 'dine_in') && !tables.some(t => t.id === (assignments[r.id] || r.own_active_table_id || r.table_id) && (!t.busy || t.id === r.own_active_table_id)))} className="rounded bg-ui-primary px-4 py-2 text-white" onClick={() => void decide(r, true)}>{header ? 'قبول طلب العميل' : 'قبول وفتح الفاتورة'}</button>
          <button disabled={busy} onClick={() => void decide(r, false)}>رفض</button>
        </div></>}
        {!readOnly && !canReview && <p className="mt-2 text-sm text-ui-subtle">بانتظار اعتماد الموظف المخوّل لهذا الفرع.</p>}
      </article>)}
    </div>}
  </section>;
}
