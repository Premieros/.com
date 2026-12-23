import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useCan } from '@/lib/permissions';
import { useLanguage } from '@/context/LanguageContext';
import { useBranchScope } from '@/lib/branchScope';
import { DesignPanel } from '@/components/design/DesignPanel';
import { Button } from '@/components/Button';
import { IncomingChequeReceiptPanel, type ChequeReceiptLoaders } from './IncomingChequeReceiptPanel';
import { IncomingChequeLifecyclePanel } from './IncomingChequeLifecyclePanel';
import type { LifecycleChoiceLoader } from '../services/incomingChequeLifecycle';
import { IncomingChequeRecoveryPanel, type IncomingChequeRecoveryFactory } from './IncomingChequeRecoveryPanel';
import { parseIncomingChequePage, type IncomingChequeLoader, type IncomingChequePage, type IncomingChequeCursor } from '../services/incomingChequeRead';

export function IncomingChequeRegister({ load, recovery, lifecycle, receipt }: { load: IncomingChequeLoader; recovery?: IncomingChequeRecoveryFactory; lifecycle?: LifecycleChoiceLoader; receipt?: ChequeReceiptLoaders }) {
  const { user, session, loading } = useAuth();
  const { lang } = useLanguage();
  const can = useCan();
  const scope = useBranchScope();
  if (loading || scope.loading || !user?.id || session?.user.id !== user.id ||
      !can('accounts.view') || !can('sales.view') || !can('customers.view') ||
      !can('accounting.reconciliation.manage')) return null;
  const branch = scope.actionBranchId;
  if (!branch || !scope.selectedBranchSet.has(branch)) return null;
  const recoveryFactory = can('accounting.journal.post') && can('sales.payment.receive') ? recovery : undefined;
  return <ScopedRegister key={JSON.stringify([user.id, branch])} actor={user.id} branch={branch} ar={lang === 'ar'} load={load} recovery={recoveryFactory} lifecycle={recoveryFactory ? lifecycle : undefined} receipt={recoveryFactory ? receipt : undefined} />;
}

function ScopedRegister({ actor, branch, ar, load, recovery, lifecycle, receipt }: { actor: string; branch: string; ar: boolean; load: IncomingChequeLoader; recovery?: IncomingChequeRecoveryFactory; lifecycle?: LifecycleChoiceLoader; receipt?: ChequeReceiptLoaders }) {
  const [page, setPage] = useState<IncomingChequePage | null>(null);
  const [trail, setTrail] = useState<(IncomingChequeCursor | null)[]>([null]);
  const cursor = trail[trail.length - 1] ?? null;
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setPage(null); setBusy(true); setFailed(false);
    try {
      const response = parseIncomingChequePage(await load(branch, cursor), branch, cursor);
      if (request !== generation.current) return;
      if (!response) setFailed(true);
      else setPage(response);
    } catch {
      if (request === generation.current) setFailed(true);
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }, [branch, cursor, load]);
  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);
  const labels = ar ? {
    pending: 'تحت التحصيل', cleared: 'تم التحصيل', returned: 'مرتد',
  } : { pending: 'Pending clearance', cleared: 'Cleared', returned: 'Returned' };
  const headings = ar ? ['رقم الشيك', 'العميل', 'الفاتورة', 'المبلغ (عملة الفرع)', 'تاريخ الإصدار', 'الاستحقاق', 'الحالة']
    : ['Cheque number', 'Customer', 'Invoice', 'Amount (branch currency)', 'Issue date', 'Due date', 'Status'];
  return <DesignPanel title={ar ? 'الشيكات الواردة' : 'Incoming cheques'}
    description={(lifecycle||receipt)&&recovery ? (ar?'معاينة تجريبية مع إجراءات مقيّدة للفرع النشط.':'Opt-in scoped lifecycle pilot.') : (ar ? 'معاينة قراءة فقط للفرع النشط؛ التسجيل والتسوية غير مفعّلين.' : 'Read-only pilot for the active branch; receipt and settlement are disabled.')}
    testId="incoming-cheque-register"
    actions={<Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>{ar ? 'تحديث' : 'Refresh'}</Button>}>
    {recovery && <IncomingChequeRecoveryPanel scope={{ actorId: actor, branchId: branch }} ar={ar} createClient={recovery} onVerified={() => void refresh()} renderAction={(lifecycle||receipt) && page ? (submit,busy) => <>{receipt&&<IncomingChequeReceiptPanel branch={branch} ar={ar} load={receipt} submit={submit} busy={busy}/>} {lifecycle&&<IncomingChequeLifecyclePanel branch={branch} ar={ar} rows={page.rows} load={lifecycle} submit={submit} busy={busy}/>}</> : undefined} />}
    {busy && <p role="status">{ar ? 'جاري تحميل الشيكات...' : 'Loading cheques...'}</p>}
    {failed && <p role="alert" className="text-ui-danger">{ar ? 'تعذر التحقق من سجل الشيكات لهذا الفرع.' : 'Could not verify the cheque register for this branch.'}</p>}
    {page && page.rows.length === 0 && <p>{ar ? 'لا توجد شيكات ضمن نطاق العرض المسموح.' : 'No cheques in the permitted scope.'}</p>}
    {page && page.rows.length > 0 && <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr>{headings.map(h => <th scope="col" key={h} className="p-2 text-start text-ui-muted">{h}</th>)}</tr></thead>
        <tbody>{page.rows.map(row => <tr key={row.id} className="border-t border-ui-border">
          <td className="p-2">{row.instrument_number}</td><td className="p-2">{row.customer_name}</td>
          <td className="p-2">{row.invoice_number}</td><td className="p-2 tabular-nums">{row.amount}</td>
          <td className="p-2">{row.issued_on}</td><td className="p-2">{row.due_on}</td>
          <td className="p-2">{labels[row.state]}{row.overdue ? (ar ? ' — متأخر' : ' — Overdue') : ''}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {(page || trail.length > 1) && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border pt-3 text-sm">
      <span>{ar ? 'صفحة' : 'Page'} {trail.length}{page ? ` · ${page.rows.length} ${ar ? 'شيكًا' : 'cheques'}` : ''}</span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy || trail.length === 1} onClick={() => setTrail(prev => prev.slice(0, -1))}>{ar ? 'السابق' : 'Previous'}</Button>
        <Button size="sm" variant="outline" disabled={busy || !page?.next_cursor} onClick={() => {
          const next = page?.next_cursor;
          if (next) setTrail(prev => prev[prev.length - 1] === next ? prev : [...prev, next]);
        }}>{ar ? 'التالي' : 'Next'}</Button>
      </div>
    </div>}
  </DesignPanel>;
}
