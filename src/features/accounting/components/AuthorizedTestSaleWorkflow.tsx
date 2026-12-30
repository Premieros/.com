import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/api';
import { Button } from '@/components/Button';

type Preview = {
  invoice_number: string; branch_name: string; recorded_sale_total: number;
  recorded_refund: number; recorded_original_vat: number; recorded_refund_journal_vat: number;
  residual_cash: number; residual_revenue: number; residual_vat: number;
  stock_restoration_verified: true; active_state_verified: true; open_period_verified: true;
  authoritative_business_date: string;
};
type Enrollment = { allowlist_id: string; source_digest: string; invoice_number: string; preview: Preview };
type Ready = { case_id: string; source_digest: string; invoice_number: string; authoritative_business_date: string };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function parseEnrollment(v: unknown, branch: string): Enrollment | null {
  if (!object(v) || v.success !== true || v.review_only !== true || v.enrolled !== false ||
    v.activation_available !== false || v.branch_id !== branch || !text(v.allowlist_id) ||
    !digest(v.source_digest) || !text(v.invoice_number) || !object(v.preview)) return null;
  const p = v.preview;
  if (p.success !== true || p.review_only !== true || p.activation_available !== false ||
    p.invoice_number !== v.invoice_number || !text(p.branch_name) || !text(p.authoritative_business_date) ||
    p.stock_restoration_verified !== true || p.active_state_verified !== true || p.open_period_verified !== true ||
    !['recorded_sale_total', 'recorded_refund', 'recorded_original_vat', 'recorded_refund_journal_vat',
      'residual_cash', 'residual_revenue', 'residual_vat'].every(k => number(p[k]))) return null;
  return { allowlist_id: v.allowlist_id, source_digest: v.source_digest, invoice_number: v.invoice_number,
    preview: p as unknown as Preview };
}
function parseReady(v: unknown, branch: string): Ready | null {
  if (!object(v) || v.success !== true || v.enrolled !== true || v.activation_available !== true ||
    v.branch_id !== branch || v.old_day_seal_required !== true || !text(v.case_id) || !digest(v.source_digest) ||
    !text(v.invoice_number) || !text(v.authoritative_business_date) ||
    v.residual_cash !== 2.8 || v.residual_revenue !== 2.46 || v.residual_vat !== 0.34) return null;
  return { case_id: v.case_id, source_digest: v.source_digest, invoice_number: v.invoice_number,
    authoritative_business_date: v.authoritative_business_date };
}
const phrase = 'CONFIRM TEST ADJUSTMENT';
const amount = (v: number) => v.toFixed(2);
type Receipt = { event_id: string; journal_id: string };
type StableRequest = { key: string; id: string };

/** Exact preconfigured single-case workflow. The server owns all source IDs,
 * amounts, authorization and state; input is limited to typed confirmation. */
export function AuthorizedTestSaleWorkflow({ branchId, isAr }: { branchId: string; isAr: boolean }) {
  const tr = (ar: string, en: string) => isAr ? ar : en;
  const version = useRef(0), flight = useRef(false);
  const enrollmentRequest = useRef<StableRequest | null>(null);
  const confirmationRequest = useRef<StableRequest | null>(null);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [enrolled, setEnrolled] = useState(false);
  const [ready, setReady] = useState<Ready | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [invoice, setInvoice] = useState(''), [typedPhrase, setTypedPhrase] = useState('');
  const [test, setTest] = useState(false), [cash, setCash] = useState(false), [seal, setSeal] = useState(false);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  useEffect(() => () => { version.current++; flight.current = false; }, []);
  useEffect(() => {
    version.current++; flight.current = false; enrollmentRequest.current = null; confirmationRequest.current = null;
    setEnrollment(null); setEnrolled(false); setReady(null); setReceipt(null); setInvoice(''); setTypedPhrase('');
    setTest(false); setCash(false); setSeal(false); setBusy(false); setMessage('');
  }, [branchId]);

  function resetInputs() { setInvoice(''); setTypedPhrase(''); setTest(false); setCash(false); setSeal(false); }
  function stable(ref: { current: StableRequest | null }, key: string) {
    if (ref.current?.key !== key) ref.current = { key, id: crypto.randomUUID() };
    return ref.current.id;
  }
  async function run(action: (seq: number) => Promise<void>) {
    if (flight.current) return;
    flight.current = true; const seq = ++version.current; setBusy(true); setMessage('');
    try { await action(seq); }
    catch { if (seq === version.current) setMessage(tr('تعذر التحقق من النتيجة. أعد المراجعة بنفس الطلب.', 'Could not verify the result. Review again using the same request.')); }
    finally { if (seq === version.current) { flight.current = false; setBusy(false); } }
  }
  function errorMessage(data: unknown) {
    const code = object(data) && text(data.error) ? data.error : '';
    if (code === 'AUTHORIZATION_EVIDENCE_CHANGED') return tr('تغيرت الأدلة. يلزم مراجعة واعتماد جديد.', 'Evidence changed. A new review and authorization are required.');
    if (code === 'LIFECYCLE_GUARD_NOT_READY' || code === 'CONSUMERS_NOT_READY') return tr('الإغلاق أو التقارير غير جاهزة؛ لم يتم أي تصحيح.', 'Closing or reports are not ready; no correction was made.');
    return tr('لا يوجد اعتماد متاح لهذا الإجراء. لم يتم أي تعديل محاسبي.', 'No authorization is available for this action. No accounting change was made.');
  }
  async function reviewCase() {
    await run(async seq => {
      setEnrollment(null); setReady(null); resetInputs();
      const { data, error } = await supabase.rpc('review_authorized_test_sale_case', { p_branch: branchId });
      if (seq !== version.current) return;
      if (error) { setMessage(errorMessage(null)); return; }
      if (object(data) && data.success === true && data.enrolled === true && data.activation_available === false && data.branch_id === branchId) {
        setEnrolled(true); return;
      }
      const parsed = parseEnrollment(data, branchId);
      if (!parsed) { setMessage(errorMessage(data)); return; }
      stable(enrollmentRequest, parsed.allowlist_id + ':' + parsed.source_digest);
      setEnrollment(parsed); setEnrolled(false);
    });
  }
  const canEnroll = !!enrollment && invoice === enrollment.invoice_number && test && cash && !busy;
  async function enroll() {
    if (!canEnroll || !enrollment) return;
    const req = enrollmentRequest.current;
    if (req?.key !== enrollment.allowlist_id + ':' + enrollment.source_digest) return;
    await run(async seq => {
      const { data, error } = await supabase.rpc('enroll_authorized_test_sale_case', {
        p_allowlist: enrollment.allowlist_id, p_request: req.id, p_source_digest: enrollment.source_digest,
        p_confirm_invoice: invoice, p_test: true, p_no_money: true,
      });
      if (seq !== version.current) return;
      if (error || !object(data) || data.success !== true || data.enrolled !== true || data.activation_available !== false || !text(data.case_id)) {
        setMessage(errorMessage(data)); return;
      }
      setEnrollment(null); setEnrolled(true); resetInputs();
      setMessage(tr('تم تسجيل اعتماد الحالة فقط؛ لم يتم أي تصحيح.', 'Case enrollment recorded only; no correction was made.'));
    });
  }
  async function reviewConfirmation() {
    await run(async seq => {
      setReady(null); resetInputs();
      const { data, error } = await supabase.rpc('review_enrolled_test_sale_confirmation', { p_branch: branchId });
      if (seq !== version.current) return;
      if (error) { setMessage(errorMessage(null)); return; }
      if (object(data) && data.success === true && data.confirmed === true && data.activation_available === false &&
        data.branch_id === branchId && text(data.event_id) && text(data.journal_id)) {
        setReceipt({ event_id: data.event_id, journal_id: data.journal_id }); return;
      }
      const parsed = parseReady(data, branchId);
      if (!parsed) { setMessage(errorMessage(data)); return; }
      stable(confirmationRequest, parsed.case_id + ':' + parsed.source_digest); setReady(parsed);
    });
  }
  const canConfirm = !!ready && invoice === ready.invoice_number && typedPhrase === phrase && test && cash && seal && !busy && !receipt;
  async function confirm() {
    if (!canConfirm || !ready) return;
    const req = confirmationRequest.current;
    if (req?.key !== ready.case_id + ':' + ready.source_digest) return;
    await run(async seq => {
      const { data, error } = await supabase.rpc('confirm_authorized_test_sale_case', {
        p_case: ready.case_id, p_request: req.id, p_source_digest: ready.source_digest, p_confirm_invoice: invoice,
        p_confirm_phrase: typedPhrase, p_test: true, p_no_money: true, p_seal_understood: true,
      });
      if (seq !== version.current) return;
      if (error || !object(data) || data.success !== true || !text(data.event_id) || !text(data.journal_id)) {
        setMessage(error ? tr('تعذر تأكيد النتيجة. لا تبدأ طلباً جديداً؛ أعد المحاولة بنفس الطلب.', 'Result could not be confirmed. Retry the same request, not a new one.') : errorMessage(data));
        return;
      }
      setReceipt({ event_id: data.event_id, journal_id: data.journal_id }); setReady(null); resetInputs();
    });
  }
  return <section className="space-y-4" aria-label={tr('مراجعة حالة اختبار محددة', 'Authorized test-sale review')}>
    <p className="text-sm text-ui-muted">{tr('حالة محددة معتمدة مسبقاً فقط. المراجعة وتسجيل الاعتماد منفصلان عن التصحيح.', 'One preauthorized case only. Review and enrollment are separate from correction.')}</p>
    {!enrollment && !enrolled && !receipt && <Button variant="secondary" onClick={() => void reviewCase()} disabled={busy}>{tr('عرض الحالة المعتمدة', 'Review authorized case')}</Button>}
    {enrollment && <div className="space-y-3">
      <p className="font-medium text-ui-text">{enrollment.preview.branch_name} · {enrollment.invoice_number}</p>
      <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm"><tbody>
        {[
          [tr('البيع المسجل','Recorded sale'), enrollment.preview.recorded_sale_total],
          [tr('المرتجع المسجل','Recorded refund'), enrollment.preview.recorded_refund],
          [tr('الضريبة الأصلية','Original tax'), enrollment.preview.recorded_original_vat],
          [tr('ضريبة قيد المرتجع','Refund journal tax'), enrollment.preview.recorded_refund_journal_vat],
          [tr('فرق النقد بالقيد','Recorded cash residual'), enrollment.preview.residual_cash],
          [tr('فرق الإيراد','Revenue residual'), enrollment.preview.residual_revenue],
          [tr('فرق الضريبة','VAT residual'), enrollment.preview.residual_vat],
        ].map(([label, value]) => <tr key={label as string} className="border-b border-ui-border"><th scope="row" className="py-2 text-start font-normal">{label}</th><td dir="ltr" className="py-2 text-end tabular-nums">{amount(value as number)}</td></tr>)}
      </tbody></table></div>
      <p className="text-sm">{tr('استعادة المخزون مطابقة للأدلة، والفترة المحاسبية مفتوحة. يوم العمل:', 'Stock restoration evidence matches; accounting period open. Business day:')} {enrollment.preview.authoritative_business_date}</p>
      <label className="block text-sm">{tr('اكتب رقم الفاتورة حرفياً', 'Type the exact invoice number')}<input dir="ltr" value={invoice} disabled={busy} onChange={e => setInvoice(e.target.value)} className="mt-1 block w-full rounded border border-ui-border bg-ui-surface p-2" /></label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={test} disabled={busy} onChange={e => setTest(e.target.checked)} />{tr('أؤكد أن هذه الفاتورة اختبار فقط.', 'I confirm this receipt is test-only.')}</label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={cash} disabled={busy} onChange={e => setCash(e.target.checked)} />{tr('أؤكد عدم استلام أو صرف نقود فعلية.', 'I confirm no physical cash was received or paid.')}</label>
      <Button variant="secondary" disabled={!canEnroll} onClick={() => void enroll()}>{tr('تسجيل الاعتماد فقط', 'Enroll case only')}</Button>
    </div>}
    {enrolled && !ready && !receipt && <Button variant="secondary" onClick={() => void reviewConfirmation()} disabled={busy}>{tr('التحقق من الاعتماد النهائي', 'Check final authorization')}</Button>}
    {ready && !receipt && <div className="space-y-3">
      <p className="font-medium">{ready.invoice_number} · {ready.authoritative_business_date}</p>
      <div role="note" className="rounded border border-ui-border bg-ui-page-alt p-3 text-sm">{tr('بعد التصحيح يجب إغلاق الوردية الحالية ثم إغلاق يوم العمل المحدد قبل فتح وردية جديدة. لن يغلق النظام اليوم تلقائياً ولن يتحرك نقد أو مخزون.', 'After correction, close the current shift and seal the specified business day before opening another shift. Nothing closes automatically, and no cash or inventory moves.')}</div>
      <label className="block text-sm">{tr('اكتب رقم الفاتورة حرفياً','Type the exact invoice number')}<input dir="ltr" value={invoice} disabled={busy} onChange={e => setInvoice(e.target.value)} className="mt-1 block w-full rounded border border-ui-border bg-ui-surface p-2" /></label>
      <label className="block text-sm">{tr('اكتب العبارة حرفياً','Type the exact phrase')}: {phrase}<input dir="ltr" value={typedPhrase} disabled={busy} onChange={e => setTypedPhrase(e.target.value)} className="mt-1 block w-full rounded border border-ui-border bg-ui-surface p-2" /></label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={test} disabled={busy} onChange={e => setTest(e.target.checked)} />{tr('اختبار فقط.','Test-only.')}</label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={cash} disabled={busy} onChange={e => setCash(e.target.checked)} />{tr('لم يتم استلام أو صرف نقود فعلية.','No physical cash received or paid.')}</label>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={seal} disabled={busy} onChange={e => setSeal(e.target.checked)} />{tr('فهمت ضرورة إغلاق اليوم المحدد قبل فتح وردية جديدة.','I understand the specified day must be sealed before opening a new shift.')}</label>
      <Button disabled={!canConfirm} onClick={() => void confirm()}>{tr('تأكيد التصحيح المحدد','Confirm exact correction')}</Button>
    </div>}
    {receipt && <p role="status" className="text-sm font-medium">{tr('تم التحقق من إيصال التصحيح. لا تكرر العملية. يجب إغلاق يوم العمل المحدد قبل فتح وردية جديدة.', 'Correction receipt verified. Do not repeat. Seal the specified business day before opening another shift.')}</p>}
    {message && <p role="status" className="text-sm text-ui-muted">{message}</p>}
  </section>;
}
