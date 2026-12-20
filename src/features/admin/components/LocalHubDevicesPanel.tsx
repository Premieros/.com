import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Server, ShieldCheck, Smartphone } from 'lucide-react';
import { Button } from '@/components/Button';
import { Modal } from '@/components/Modal';

type Pairing = {
  requestId: string; kind: 'hub' | 'device'; userId: string; fingerprint: string;
  requestedAt: number; expiresAt: number; state: 'pending' | 'approved' | 'denied'; decidedBy: string | null;
};
type Device = { deviceId: string; userId: string; revoked: number };
type Hub = { registered: boolean; hubId?: string; expiresAt?: number; leaseExpired?: boolean; suspended?: boolean; suspendedAt?: number | null; suspensionReceived?: boolean; suspensionReceivedAt?: number | null; devices?: Device[] };
type Snapshot = { status: Hub; pairings: Pairing[] };
type Props = { branchId: string | null; branchName: string; userId: string | null; accessToken: string | null; isAr: boolean };
type Action = { type: 'approve' | 'deny'; pairing: Pairing } | { type: 'revoke'; device: Device } | { type: 'suspend'; hubId: string } | { type: 'link'; code: string; fingerprint: string; expiresAt: number };

const API = '/api/local-hub/v1/';
const validId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(v);
const validTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
function checkedSnapshot(value: unknown): Snapshot {
  const data = value as Snapshot;
  if (!data || typeof data.status?.registered !== 'boolean' || !Array.isArray(data.pairings) || data.pairings.length > 100 ||
    !data.pairings.every(p => p && validId(p.requestId) && validId(p.userId) && /^[a-f0-9]{64}$/.test(p.fingerprint) &&
      ['hub', 'device'].includes(p.kind) && ['pending', 'approved', 'denied'].includes(p.state) && validTime(p.requestedAt) && validTime(p.expiresAt))) {
    throw new Error('LOCAL_HUB_INVALID_RESPONSE');
  }
  if (data.status.registered && (!validId(data.status.hubId) || !validTime(data.status.expiresAt) ||
    typeof data.status.leaseExpired !== 'boolean' || (data.status.suspended !== undefined && typeof data.status.suspended !== 'boolean') ||
    (data.status.suspended === true && !validTime(data.status.suspendedAt)) || (data.status.suspensionReceived !== undefined && typeof data.status.suspensionReceived !== "boolean") || (data.status.suspensionReceived === true && (!data.status.suspended || !validTime(data.status.suspensionReceivedAt))) || !Array.isArray(data.status.devices) || data.status.devices.length > 256 ||
    !data.status.devices.every(d => d && validId(d.deviceId) && validId(d.userId) && [0, 1].includes(d.revoked)))) {
    throw new Error('LOCAL_HUB_INVALID_RESPONSE');
  }
  return data;
}

async function post(route: 'admin/status' | 'admin/decide' | 'admin/revoke' | 'admin/link/inspect' | 'admin/link/approve', token: string, body: object, signal: AbortSignal) {
  const res = await fetch(API + route, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new Error('PILOT_ACCESS_DENIED');
    if (res.status === 404) throw new Error('LOCAL_HUB_PILOT_DISABLED');
    if (res.status === 409) throw new Error('PAIRING_STATE_CHANGED');
    throw new Error('LOCAL_HUB_RESULT_UNCONFIRMED');
  }
  return result;
}

// Remount the scoped panel on organization/branch user changes, so a stale
// response or an open confirmation can never be displayed in another scope.
export function LocalHubDevicesPanel(props: Props) {
  return <ScopedPanel key={String(props.userId) + ':' + String(props.branchId)} {...props} />;
}

function ScopedPanel({ branchId, branchName, userId, accessToken, isAr }: Props) {
  const tr = (ar: string, en: string) => isAr ? ar : en;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [linkCode, setLinkCode] = useState('');
  const [matched, setMatched] = useState(false);
  const active = useRef<AbortController | null>(null);
  const ready = Boolean(branchId && userId && accessToken);
  const formatTime = (v: number) => new Intl.DateTimeFormat(isAr ? 'ar-EG' : 'en', { dateStyle: 'short', timeStyle: 'short' }).format(v);

  function message(e: unknown) {
    const code = e instanceof Error ? e.message : '';
    if (code === 'PILOT_ACCESS_DENIED') return tr('جلسة غير صالحة أو لا تملك صلاحية إدارة هذا الفرع التجريبي.', 'Session invalid or not authorized for this pilot branch.');
    if (code === 'LOCAL_HUB_PILOT_DISABLED') return tr('خدمة إدارة الأجهزة التجريبية غير مفعّلة.', 'Pilot device management is not enabled.');
    if (code === 'PAIRING_STATE_CHANGED') return tr('تغيرت حالة الطلب أو انتهت صلاحيته. حدّث القائمة قبل اتخاذ قرار آخر.', 'The request changed or expired. Refresh before deciding again.');
    return tr('تعذر تأكيد النتيجة. حدّث القائمة للتحقق، ولا تعِد القرار تلقائيًا.', 'Result could not be confirmed. Refresh to verify; do not retry automatically.');
  }

  async function run(nextAction: Action | null) {
    if (!branchId || !userId || !accessToken || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    setBusy(true);
    setError('');
    setNotice('');
    setSnapshot(null);
    let decided = false;
    try {
      if (nextAction) {
        if (nextAction.type === 'link') {
          const result = await post('admin/link/approve', accessToken, { branchId, code: nextAction.code, fingerprint: nextAction.fingerprint }, controller.signal);
          if (result?.approved !== true || !validId(result.hubId) || result.deliveryPending !== true) throw new Error('LOCAL_HUB_INVALID_RESPONSE');
          if (active.current === controller) { setNotice('linked'); setLinkCode(''); }
        } else if (nextAction.type === 'suspend') {
          const result = await post('admin/revoke', accessToken, { branchId, kind: 'hub', targetId: nextAction.hubId }, controller.signal);
          if (result?.revoked !== true || result?.suspended !== true || typeof result?.deliveryPending !== 'boolean') throw new Error('LOCAL_HUB_INVALID_RESPONSE');
          if (active.current === controller) setNotice(result.deliveryPending ? 'suspended' : 'received');
        } else if (nextAction.type === 'revoke') {
          const result = await post('admin/revoke', accessToken, { branchId, kind: 'device', targetId: nextAction.device.deviceId }, controller.signal);
          if (result?.revoked !== true || result?.deliveryPending !== true) throw new Error('LOCAL_HUB_INVALID_RESPONSE');
          if (active.current === controller) setNotice('revoked');
        } else {
          const result = await post('admin/decide', accessToken, {
            branchId, requestId: nextAction.pairing.requestId, fingerprint: nextAction.pairing.fingerprint, decision: nextAction.type,
          }, controller.signal);
          if (result?.requestId !== nextAction.pairing.requestId || result?.state !== (nextAction.type === 'approve' ? 'approved' : 'denied'))
            throw new Error('LOCAL_HUB_INVALID_RESPONSE');
          if (active.current === controller) setNotice(nextAction.type);
        }
        decided = true;
      }
      const result = checkedSnapshot(await post('admin/status', accessToken, { branchId }, controller.signal));
      if (active.current === controller) setSnapshot(result);
    } catch (e) {
      if (active.current === controller) setError(decided ? 'REFRESH_AFTER_DECISION_FAILED' : message(e));
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  // Session change clears displayed details and pending confirmations. An
  // in-flight mutation may already be committed; no retry or assumed reversal.
  useEffect(() => {
    setSnapshot(null); setAction(null); setLinkCode(''); setMatched(false); setError(''); setNotice(''); setBusy(false);
    if (ready) void run(null);
    return () => { const old = active.current; active.current = null; old?.abort(); };
    // Scope/user/session are explicit dependencies; no re-fetch on unrelated render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, userId, accessToken, ready]);

  async function inspectLink() {
    const code = linkCode.trim();
    if (!branchId || !accessToken || active.current || !/^[A-Za-z0-9_-]{32}$/.test(code)) return;
    const controller = new AbortController(); active.current = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await post('admin/link/inspect', accessToken, { branchId, code }, controller.signal);
      if (result?.branchId !== branchId || typeof result.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(result.fingerprint) ||
          !validTime(result.expiresAt) || result.expiresAt <= Date.now()) throw new Error('LOCAL_HUB_INVALID_RESPONSE');
      if (active.current === controller) open({ type: 'link', code, fingerprint: result.fingerprint, expiresAt: result.expiresAt });
    } catch (e) { if (active.current === controller) setError(message(e)); }
    finally { clearTimeout(timer); if (active.current === controller) { active.current = null; setBusy(false); } }
  }
  function open(next: Action) {
    setMatched(false); setAction(next);
  }
  const status = snapshot?.status;
  const confirmation = action?.type === 'link' ? tr('اعتماد ربط الجهاز', 'Confirm device link') : action?.type === 'approve' ? tr('تأكيد الموافقة', 'Confirm approval') :
    action?.type === 'deny' ? tr('تأكيد الرفض', 'Confirm denial') : action?.type === 'suspend' ? tr('تأكيد إيقاف الخادم', 'Confirm hub suspension') : tr('تأكيد إبطال التفويض', 'Confirm revocation');

  return (
    <section className="space-y-4" data-testid="local-hub-devices-panel" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ui-border bg-ui-surface p-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-bold text-ui-text"><Server className="h-5 w-5 text-ui-primary" />{tr('أجهزة التشغيل المحلي', 'Local operation devices')}</h2>
          <p className="mt-1 text-sm text-ui-muted">{tr('الفرع النشط:', 'Active branch:')} {branchName || tr('غير محدد', 'Not selected')}</p>
        </div>
        <Button variant="outline" disabled={!ready || busy} onClick={() => void run(null)}>
          <RefreshCw className="h-4 w-4" />{tr('تحديث القائمة', 'Refresh')}
        </Button>
      </div>
      {!ready && <p role="status" className="rounded-xl border border-ui-border p-4 text-sm text-ui-muted">{tr('اختر فرعًا نشطًا وسجّل الدخول عبر الإنترنت لإدارة الأجهزة.', 'Select an active branch and sign in online to manage devices.')}</p>}
      {busy && <p role="status" className="text-sm text-ui-muted">{tr('جاري التحقق من سجل الأجهزة…', 'Checking device registry…')}</p>}
      {notice && <p role="status" className="rounded-xl border border-ui-border bg-ui-surface p-3 text-sm text-ui-text">
        {notice === 'linked' ? tr('سُجل الربط لهذا الفرع. استلام التفويض وبدء الجهاز غير مؤكدين بعد.', 'Link registered for this branch. Device receipt and startup are not confirmed yet.') : notice === 'received' ? tr('تم تأكيد الاستلام من الجهاز.', 'Device acknowledged receipt.') : notice === 'approve' ? tr('سُجلت الموافقة. يجب أن يكمل الجهاز التسجيل بإثبات جديد.', 'Approval recorded. The device must finish enrollment with a new proof.') :
          notice === 'deny' ? tr('سُجل رفض الطلب.', 'Request denied.') :
          notice === 'suspended' ? tr('سُجل إيقاف الخادم مركزيًا — بانتظار الاستلام.', 'Hub suspended centrally. Delivery to the hub is unconfirmed.') :
          tr('سُجل الإبطال مركزيًا. قد يظل الجهاز يعمل حتى يستلم قائمة الإبطال أو تنتهي صلاحية تفويضه.', 'Revocation recorded centrally. The device may continue until it receives the revocation list or its grant expires.')}
      </p>}
      {error && <p role="alert" className="rounded-xl border border-ui-border bg-ui-surface p-3 text-sm text-ui-danger">
        {error === 'REFRESH_AFTER_DECISION_FAILED' ? tr('تم تأكيد القرار لكن تعذر تحديث القائمة. حدّثها للتحقق.', 'Decision confirmed, but refresh failed. Refresh to verify.') : error}
      </p>}
      {snapshot && status && (
        <>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-4">
            <h3 className="font-bold text-ui-text">{tr('خادم الفرع', 'Branch hub')}</h3>
            <p className="mt-2 text-sm text-ui-text">{!status.registered ? tr('لم يكتمل تسجيل خادم', 'No hub has completed enrollment') :
              status.suspended ? (status.suspensionReceived ? tr('موقوف مركزيًا — تم تأكيد الاستلام', 'Centrally suspended — receipt confirmed') : tr('موقوف مركزيًا — بانتظار الاستلام', 'Centrally suspended — awaiting receipt')) :
              status.leaseExpired ? tr('مسجل — التفويض منتهٍ', 'Registered — lease expired') : tr('مسجل — التفويض ساري', 'Registered — lease valid')}</p>
            {!status.registered && <div className="mt-3 space-y-2">
              <label className="block text-sm text-ui-text" htmlFor="hub-link-code">{tr('رمز الربط من Windows', 'Link code from Windows')}</label>
              <input id="hub-link-code" dir="ltr" autoComplete="off" spellCheck={false} maxLength={32} value={linkCode} onChange={e => setLinkCode(e.target.value)} className="w-full rounded-lg border border-ui-border bg-ui-surface p-2 font-mono text-sm text-ui-text" />
              <Button size="sm" disabled={busy || !/^[A-Za-z0-9_-]{32}$/.test(linkCode.trim())} onClick={() => void inspectLink()}>{tr('فحص طلب الربط', 'Inspect link request')}</Button>
            </div>}
            {status.registered && <dl className="mt-3 space-y-2 text-sm">
              <div className="grid gap-1 sm:grid-cols-[10rem_1fr]"><dt className="text-ui-muted">{tr('معرّف الخادم', 'Hub ID')}</dt><dd className="break-all font-mono text-ui-text" dir="ltr">{status.hubId}</dd></div>
              <div className="grid gap-1 sm:grid-cols-[10rem_1fr]"><dt className="text-ui-muted">{tr('انتهاء التفويض', 'Lease expiry')}</dt><dd className="text-ui-text">{formatTime(status.expiresAt!)}</dd></div>
            </dl>}
            {status.registered && status.suspended === false && status.hubId && <div className="mt-3">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => open({ type: 'suspend', hubId: status.hubId! })}>{tr('إيقاف خادم الفرع', 'Suspend branch hub')}</Button>
            </div>}
            <p className="mt-3 text-xs leading-relaxed text-ui-muted">{tr('هذه حالة التسجيل المركزي؛ ليست اختبارًا لاتصال الجهاز أو جاهزية المبيعات المحلية.', 'This is central registration status, not a live connectivity or local sales readiness test.')}</p>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-4">
            <h3 className="font-bold text-ui-text">{tr('طلبات الربط', 'Pairing requests')}</h3>
            {snapshot.pairings.length === 0 && <p className="mt-3 text-sm text-ui-muted">{tr('لا توجد طلبات ربط سارية.', 'No current pairing requests.')}</p>}
            <div className="mt-3 divide-y divide-ui-border">
              {snapshot.pairings.map(p => (
                <article key={p.requestId} className="space-y-2 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="flex items-center gap-2 text-sm font-semibold text-ui-text">{p.kind === 'hub' ? <Server className="h-4 w-4" /> : <Smartphone className="h-4 w-4" />}{p.kind === 'hub' ? tr('خادم فرع', 'Branch hub') : tr('جهاز مستخدم', 'User device')}</h4>
                    <span className="text-sm font-medium text-ui-text">{p.state === 'pending' ? tr('بانتظار الموافقة', 'Awaiting approval') : p.state === 'approved' ? tr('موافق عليه — ينتظر الجهاز', 'Approved — awaiting device') : tr('مرفوض', 'Denied')}</span>
                  </div>
                  <p className="break-all text-xs text-ui-muted">{tr('المستخدم:', 'User:')} <bdi>{p.userId}</bdi></p>
                  <p className="text-xs text-ui-muted">{tr('بصمة المفتاح العامة', 'Public-key fingerprint')}</p>
                  <code dir="ltr" className="block break-all rounded-lg bg-ui-page-alt p-2 text-xs text-ui-text">{p.fingerprint}</code>
                  <p className="text-xs text-ui-muted">{tr('ينتهي الطلب:', 'Expires:')} {formatTime(p.expiresAt)}</p>
                  {p.state === 'pending' && !status.suspended && <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => open({ type: 'approve', pairing: p })}>{tr('موافقة', 'Approve')}</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => open({ type: 'deny', pairing: p })}>{tr('رفض', 'Deny')}</Button>
                  </div>}
                </article>
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-4">
            <h3 className="font-bold text-ui-text">{tr('الأجهزة المسجلة', 'Registered devices')}</h3>
            {!status.devices?.length && <p className="mt-3 text-sm text-ui-muted">{tr('لا توجد أجهزة مسجلة.', 'No registered devices.')}</p>}
            <div className="mt-3 divide-y divide-ui-border">
              {status.devices?.map(d => <article key={d.deviceId} className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="break-all text-sm font-semibold text-ui-text" dir="ltr">{d.deviceId}</p>
                  <p className="break-all text-xs text-ui-muted">{tr('المستخدم:', 'User:')} <bdi>{d.userId}</bdi></p>
                  <p className="text-xs text-ui-muted">{d.revoked ? tr('مبطل مركزيًا — وصول الإبطال غير مؤكد', 'Centrally revoked — delivery unconfirmed') : tr('مسجل مركزيًا', 'Centrally registered')}</p>
                </div>
                {!d.revoked && <Button size="sm" variant="outline" disabled={busy} onClick={() => open({ type: 'revoke', device: d })}>{tr('إبطال التفويض', 'Revoke')}</Button>}
              </article>)}
            </div>
          </div>
        </>
      )}
      {action && <Modal open onClose={() => setAction(null)} title={confirmation} manageFocus closeLabel={tr('إغلاق', 'Close')}>
        <div className="space-y-4">
          <p className="text-sm text-ui-text">{tr('الفرع:', 'Branch:')} {branchName}</p>
          {action.type === 'link' ? <>
            <code dir="ltr" className="block break-all rounded-lg bg-ui-page-alt p-3 text-xs text-ui-text">{action.fingerprint}</code>
            <p className="text-sm text-ui-muted">{tr('ينتهي الطلب:', 'Expires:')} {formatTime(action.expiresAt)}</p>
            <label className="flex items-start gap-2 text-sm text-ui-text">
              <input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} className="mt-1" />
              {tr('قارنت البصمة كاملة مع جهاز Windows وأوافق على ربطه بهذا الفرع فقط.', 'I matched the full fingerprint on Windows and approve this branch only.')}
            </label>
          </> : action.type === 'suspend' ? <>
            <p className="break-all text-sm text-ui-text" dir="ltr">{action.hubId}</p>
            <p className="text-sm text-ui-muted">{tr('سيمنع القرار التجديد وإصدار تفويضات جديدة. يتوقف الخادم عند استلام القرار الموقّع أو انتهاء التفويض. لا تُحذف البيانات ولا تتاح إعادة التفعيل التلقائية.', 'This prevents renewal and new grants. The hub stops on receiving the signed decision or lease expiry. Data is retained; automatic reactivation is not available.')}</p>
            <label className="flex items-start gap-2 text-sm text-ui-text">
              <input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} className="mt-1" />
              {tr('راجعت معرّف الخادم وأفهم أن استعادته تحتاج إجراءً معتمدًا.', 'I verified the hub ID and understand recovery requires an approved procedure.')}
            </label>
          </> : action.type === 'revoke' ? <>
            <p className="break-all text-sm text-ui-text" dir="ltr">{action.device.deviceId}</p>
            <p className="text-sm text-ui-muted">{tr('سيُسجل الإبطال مركزيًا. لا يعني ذلك أن الجهاز غير المتصل استلمه بالفعل.', 'Revocation will be recorded centrally. This does not mean the offline device has received it.')}</p>
          </> : <>
            <p className="break-all text-sm text-ui-text">{tr('المستخدم:', 'User:')} <bdi>{action.pairing.userId}</bdi></p>
            <code dir="ltr" className="block break-all rounded-lg bg-ui-page-alt p-3 text-xs text-ui-text">{action.pairing.fingerprint}</code>
            {action.type === 'approve' && <label className="flex items-start gap-2 text-sm text-ui-text">
              <input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} className="mt-1" />
              {tr('قارنت بصمة المفتاح مع الجهاز المطلوب تسجيله وتأكدت من هويته.', 'I compared the fingerprint with the device being enrolled and verified its identity.')}
            </label>}
          </>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setAction(null)}>{tr('إلغاء', 'Cancel')}</Button>
            <Button variant={action.type === 'approve' || action.type === 'link' ? 'primary' : 'danger'} disabled={busy || ((action.type === 'approve' || action.type === 'suspend' || action.type === 'link') && !matched)}
              onClick={() => { const selected = action; setAction(null); void run(selected); }}>
              {action.type === 'approve' && <ShieldCheck className="h-4 w-4" />}{confirmation}
            </Button>
          </div>
        </div>
      </Modal>}
    </section>
  );
}
