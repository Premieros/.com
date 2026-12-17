import { formatCurrency } from '@/lib/format';

export type InvoiceInstrumentRead = {
  id: string;
  branchId: string;
  partyId: string;
  invoiceId: string;
  side: 'ar' | 'ap';
  instrumentState: 'pending' | 'cleared' | 'paid' | 'returned';
  amountCents: number;
};
export type InvoiceInstrumentReadScope = {
  branchId: string;
  partyId: string;
  invoiceId: string;
  side: 'ar' | 'ap';
  total: number;
  posted: number;
  returned: number;
};
export function readInvoiceInstrumentPosition(scope: InvoiceInstrumentReadScope, entries: InvoiceInstrumentRead[]) {
  const relevant = entries.filter(e => e.branchId === scope.branchId && e.partyId === scope.partyId
    && e.invoiceId === scope.invoiceId && e.side === scope.side);
  if (!relevant.length || new Set(relevant.map(v => v.id)).size !== relevant.length) return null;
  const cents = (n: number) => Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 0.00001
    && Number.isSafeInteger(Math.round(n * 100)) && n >= 0 ? Math.round(n * 100) : NaN;
  if (![scope.total, scope.posted, scope.returned].every(n => Number.isSafeInteger(cents(n)))) return null;
  let pending = 0, settled = 0, returned = 0;
  for (const row of relevant) {
    if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) return null;
    if (row.instrumentState === 'returned') returned += row.amountCents;
    else if (row.instrumentState === 'pending') pending += row.amountCents;
    else if ((row.instrumentState === 'cleared' && scope.side === 'ar')
      || (row.instrumentState === 'paid' && scope.side === 'ap')) settled += row.amountCents;
    else return null;
  }
  const base = cents(scope.posted);
  const live = pending + settled;
  const open = Math.max(cents(scope.total) - cents(scope.returned) - base, 0) - live;
  if (![pending, settled, returned, live, base + live].every(Number.isSafeInteger) || open < 0) return null;
  return { pending, settled, returned, effectivePaid: base + live, open, state: open === 0 ? 'paid' : base + live > 0 ? 'partial' : 'unpaid' };
}

/** Read-only display pilot. No default provider or backend grants. */
export function InvoiceInstrumentReadPanel({ scope, entries, currency, lang }: {
  scope: InvoiceInstrumentReadScope;
  entries: InvoiceInstrumentRead[];
  currency: string;
  lang: 'ar' | 'en';
}) {
  const value = readInvoiceInstrumentPosition(scope, entries);
  if (!value) return null;
  const ar = lang === 'ar';
  const metrics: [string, number][] = [
    [ar ? 'شيكات معلقة محتسبة على الفاتورة' : 'Pending instruments allocated', value.pending],
    [ar ? 'شيكات تم تحصيلها أو سدادها' : 'Settled instruments allocated', value.settled],
    [ar ? 'أدوات مرتجعة غير محتسبة' : 'Returned instruments excluded', value.returned],
    [ar ? 'المدفوع شامل الأدوات' : 'Effective paid including instruments', value.effectivePaid],
    [ar ? 'المتبقي بعد احتساب الأدوات' : 'Outstanding with instruments', value.open],
  ];
  return (
    <section className="space-y-2 rounded-lg border border-ui-border p-3" aria-label={ar ? 'تخصيص الأدوات المالية' : 'Instrument allocation'}>
      <p className="font-semibold">{value.state === 'paid' ? (ar ? 'مسددة بالكامل' : 'Fully allocated')
        : value.state === 'partial' ? (ar ? 'مسددة جزئيًا' : 'Partially allocated') : (ar ? 'غير مسددة' : 'Unpaid')}</p>
      <p className="text-sm text-ui-muted">{ar ? 'الشِيك المعلّق ليس حركة خزينة.' : 'A pending instrument is not a treasury movement.'}</p>
      <dl>{metrics.map(([label, cents]) => <div key={label} className="flex justify-between text-sm">
        <dt>{label}</dt><dd>{formatCurrency(cents / 100, currency, lang)}</dd>
      </div>)}</dl>
    </section>
  );
}
