import { customerOutstanding, salesPaymentLabel, type BusinessLanguage } from '@/lib/businessMetrics';
import { formatFinancialCurrency } from '@/lib/format';
import type { ReceiptData } from '../../utils/printing';

export function ReceiptSettlementSummary({ receipt, currency, lang }: {
  receipt: ReceiptData;
  currency: string;
  lang: BusinessLanguage;
}) {
  const isAr = lang === 'ar';
  const paymentTotal = receipt.payments?.length
    ? receipt.payments.reduce((total, payment) => total + payment.amount, 0)
    : receipt.paid;
  const change = receipt.payments?.length ? Math.max(0, paymentTotal - receipt.total) : receipt.change;
  const collected = Math.max(0, Math.min(receipt.total, paymentTotal - change));
  const outstanding = customerOutstanding(receipt.total, collected, 0);
  const money = (value: number) => formatFinancialCurrency(value, currency, lang);
  const row = (label: string, amount: number) => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ui-muted">{label}</dt>
      <dd className="shrink-0 font-bold tabular-nums text-ui-text">{money(amount)}</dd>
    </div>
  );

  return (
    <div className="space-y-2 rounded-xl border border-ui-border bg-ui-surface p-3 text-sm">
      <dl className="space-y-1.5">
        {row(isAr ? 'إجمالي الفاتورة' : 'Invoice total', receipt.total)}
        {row(isAr ? 'المحصّل لهذه الفاتورة' : 'Collected for this invoice', collected)}
        {row(isAr ? 'المتبقي على الفاتورة' : 'Outstanding on this invoice', outstanding)}
        {change > 0 && row(isAr ? 'الباقي للعميل' : 'Change due to customer', change)}
      </dl>
      {!!receipt.payments?.length && (
        <dl aria-label={isAr ? 'توزيع وسائل الدفع' : 'Payment breakdown'} className="space-y-1.5 border-t border-ui-border pt-2">
          {receipt.payments.map((payment, index) => (
            <div key={`${payment.method}-${index}`} className="flex items-baseline justify-between gap-3">
              <dt className="text-ui-muted">{salesPaymentLabel(payment.method, lang)}</dt>
              <dd className="shrink-0 font-semibold tabular-nums text-ui-text">{money(payment.amount)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
