import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/Button';
import type { ChequeScope, ChequePending, ChequeAction } from '../services/incomingChequeAttempt';
import type { createBrowserChequeAttempts } from '../services/incomingChequeBrowser';

export type IncomingChequeRecoveryClient = ReturnType<typeof createBrowserChequeAttempts>;
export type IncomingChequeRecoveryFactory = (scope: ChequeScope) => IncomingChequeRecoveryClient;

export type LifecycleSubmit = (instrumentId: string, action: ChequeAction, payload: Readonly<Record<string, unknown>>) => Promise<void>;
export function IncomingChequeRecoveryPanel({ scope, ar, createClient, onVerified, renderAction }: {
  scope: ChequeScope; ar: boolean; createClient: IncomingChequeRecoveryFactory; onVerified: () => void; renderAction?: (submit: LifecycleSubmit, busy: boolean) => ReactNode;
}) {
  const client = useRef<IncomingChequeRecoveryClient | null>(null);
  const generation = useRef(0);
  const lock = useRef(false);
  const [pending, setPending] = useState<ChequePending | null>(null);
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<'none' | 'unavailable' | 'unconfirmed' | 'review_failed' | 'verified'>('none');

  useEffect(() => {
    const id = ++generation.current;
    const refresh = () => {
      if (id !== generation.current) return;
      try {
        if (!client.current) throw new Error('CLIENT_UNAVAILABLE');
        setPending(client.current.pending());
        setAvailable(true);
      } catch {
        setPending(null);
        setAvailable(false);
        setNotice('unavailable');
      }
    };
    setPending(null); setAvailable(false); setNotice('none'); setBusy(false); lock.current = false;
    try { client.current = createClient({ actorId: scope.actorId, branchId: scope.branchId }); refresh(); }
    catch { client.current = null; setNotice('unavailable'); }
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'premier:incoming-cheque-attempt:v1:' + scope.actorId + ':' + scope.branchId) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    return () => {
      generation.current++;
      client.current = null;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
    };
  }, [scope.actorId, scope.branchId, createClient]);

  async function run(mode: 'resolve' | 'review') {
    const active = client.current;
    if (!active || lock.current) return;
    const id = generation.current;
    lock.current = true;
    setBusy(true); setNotice('none');
    try {
      const current = active.pending();
      if (!current) throw new Error('NO_PENDING_ATTEMPT');
      if (mode === 'resolve') {
        if (current.result) throw new Error('ALREADY_RESOLVED');
        await active.resolve();
      } else {
        if (!current.result) throw new Error('UNRESOLVED_ATTEMPT');
        await active.acknowledge(current.attempt.operationId);
      }
      if (id !== generation.current) return;
      setPending(active.pending());
      if (mode === 'review') {
        setNotice('verified');
        onVerified();
      }
    } catch {
      if (id !== generation.current) return;
      setNotice(mode === 'resolve' ? 'unconfirmed' : 'review_failed');
      try { setPending(active.pending()); }
      catch { setPending(null); setAvailable(false); setNotice('unavailable'); }
    } finally {
      if (id === generation.current) { lock.current = false; setBusy(false); }
    }
  }

  async function submit(instrumentId: string, action: ChequeAction, payload: Readonly<Record<string, unknown>>) {
    const active = client.current;
    if (!active || lock.current) return;
    const id = generation.current;
    lock.current = true; setBusy(true); setNotice('none');
    try {
      if (active.pending()) throw new Error('RESOLVE_OR_REVIEW_EXISTING_ATTEMPT');
      await active.submit(instrumentId, action, payload);
      if (id !== generation.current) return;
      setPending(active.pending());
    } catch {
      if (id !== generation.current) return;
      setNotice('unconfirmed');
      try { setPending(active.pending()); }
      catch { setAvailable(false); setNotice('unavailable'); }
    } finally {
      if (id === generation.current) { lock.current = false; setBusy(false); }
    }
  }

  if (!available || notice === 'unavailable') return <p role="alert" className="text-sm text-ui-danger">
    {ar ? 'تعذر فتح سجل محاولات الشيكات بأمان؛ لا تبدأ عملية أخرى حتى تستعيد الاتصال أو مساحة التخزين.' : 'Cheque recovery is unavailable. Do not start another operation until secure storage and access are restored.'}
  </p>;
  if (!pending && notice === 'none') return renderAction ? <>{renderAction(submit, busy)}</> : null;
  const status = pending?.result?.status;
  return <section data-testid="incoming-cheque-recovery" aria-label={ar ? 'متابعة محاولة الشيك' : 'Cheque attempt recovery'}
    className="space-y-2 rounded-lg border border-ui-border p-3 text-sm">
    {pending && <>
      <div className="font-medium">{ar ? 'معرّف العملية' : 'Operation ID'}: <span className="break-all font-mono text-xs">{pending.attempt.operationId}</span></div>
      <p role="status">{status === 'posted'
        ? (ar ? 'تم تسجيل العملية؛ تحقّق من القيد قبل بدء عملية أخرى.' : 'Operation recorded; verify its journal before starting another.')
        : status === 'rejected'
          ? (ar ? 'رُفضت العملية ولم يُسجل قيد لها.' : 'Operation rejected; no journal was posted.')
          : status === 'not_posted'
            ? (ar ? 'تأكد عدم تسجيل العملية؛ راجع الحالة قبل البدء من جديد.' : 'Confirmed not posted; review the outcome before starting again.')
            : (ar ? 'النتيجة غير مؤكدة. لا تُكرر العملية؛ افحص نفس المحاولة.' : 'Outcome uncertain. Do not repeat the operation; check the same attempt.')}</p>
      {pending.result?.status === 'posted' && <div>{ar ? 'القيد' : 'Journal'}: <span className="break-all font-mono text-xs">{pending.result.journalId}</span></div>}
      {pending.result?.status === 'rejected' && <p>{ar ? 'سبب الرفض' : 'Reject code'}: {pending.result.error === 'CHEQUE_ACCOUNTING_DAY_CLOSED'
        ? (ar ? 'تاريخ القيد مغلق. لم تُرحّل العملية؛ راجع اليوم المحاسبي قبل تسجيلها من جديد.' : 'The accounting date is sealed. No journal was posted; review the accounting date before recording again.')
        : pending.result.error === 'CHEQUE_PILOT_NOT_ENABLED'
          ? (ar ? 'استلام شيكات جديدة غير مفعّل لهذا الفرع. لم يُسجّل قيد. راجع الإدارة.' : 'New cheque receipt is not enabled for this branch. No journal was posted; contact administration.')
          : pending.result.error}</p>}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(pending.result ? 'review' : 'resolve')}>
        {pending.result ? (status === 'posted' ? (ar ? 'تحقق من القيد' : 'Verify journal') : (ar ? 'راجعت النتيجة' : 'Acknowledge outcome'))
          : (ar ? 'افحص نفس المحاولة' : 'Check same attempt')}
      </Button>
    </>}
    {notice === 'unconfirmed' && <p role="alert" className="text-ui-danger">{ar ? 'تعذر تأكيد النتيجة؛ المحاولة محفوظة. افحصها مرة أخرى فقط.' : 'Result not confirmed; the attempt is retained. Check it again only.'}</p>}
    {notice === 'review_failed' && <p role="alert" className="text-ui-danger">{ar ? 'تعذر مطابقة دليل العملية؛ لم تُمسح المحاولة.' : 'Evidence could not be verified; the attempt was not cleared.'}</p>}
    {!pending && !busy && renderAction && notice !== 'unconfirmed' && renderAction(submit,busy)}
    {notice === 'verified' && <p role="status">{ar ? 'تمت مراجعة نتيجة العملية.' : 'Attempt outcome reviewed.'}</p>}
  </section>;
}
