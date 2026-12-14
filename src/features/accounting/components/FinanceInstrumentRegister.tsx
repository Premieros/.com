import { useState } from 'react';
import type { Instrument, InstrumentState } from '../services/instrumentPosting';
import { instrumentScreen } from '../services/instrumentPosting';

type RegisterRow = Omit<Instrument, 'state'> & { state: InstrumentState; party: string; branch: string; currency: string };
const views = ['incoming_cheque', 'outgoing_cheque', 'note_payable', 'returned_notes'] as const;
const labels = {
  ar: {
    incoming_cheque: 'الشيكات الواردة', outgoing_cheque: 'الشيكات الصادرة', note_payable: 'أوراق الدفع', returned_notes: 'الأوراق المرتجعة',
    title: 'سجل الشيكات وأوراق الدفع', pending: 'قيد الانتظار', cleared: 'تم التحصيل', paid: 'تم السداد', returned: 'مرتجع',
    fields: ['رقم الأداة','الطرف','الفرع','القيمة','تاريخ الإصدار','تاريخ الاستحقاق','الحالة','المستند'],
    empty: 'لا توجد أدوات مالية في هذا العرض.',
  },
  en: {
    incoming_cheque: 'Incoming cheques', outgoing_cheque: 'Outgoing cheques', note_payable: 'Notes payable', returned_notes: 'Returned notes',
    title: 'Cheques and notes register', pending: 'Pending', cleared: 'Cleared', paid: 'Paid', returned: 'Returned',
    fields: ['Instrument','Party','Branch','Amount','Issue date','Due date','State','Document'],
    empty: 'No instruments in this view.',
  },
} as const;

/** Isolated register surface only. Never mount on a live route without a scoped backend. */
export function FinanceInstrumentRegister({ rows, lang }: { rows: RegisterRow[]; lang: 'ar' | 'en' }) {
  const [view, setView] = useState<(typeof views)[number]>('incoming_cheque');
  const t = labels[lang];
  const visible = rows.filter(row => instrumentScreen(row.kind, row.state) === view);
  return (
    <section dir={lang === 'ar' ? 'rtl' : 'ltr'} className="space-y-4">
      <h1 className="text-xl font-semibold">{t.title}</h1>
      <div className="flex flex-wrap gap-2">
        {views.map(key => <button key={key} type="button" aria-pressed={view === key}
          className="min-h-11 rounded-lg border border-ui-border px-3 aria-pressed:border-ui-primary"
          onClick={() => setView(key)}>{t[key]}</button>)}
      </div>
      {visible.length === 0 ? <p role="status">{t.empty}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{t[view]}</caption>
            <thead><tr>{t.fields.map(field => <th className="p-2 text-start" key={field} scope="col">{field}</th>)}</tr></thead>
            <tbody>{visible.map(row => {
              const amount = new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(row.amountCents / 100) + ' ' + row.currency;
              return <tr key={row.id} className="border-b border-ui-border">
                <th className="p-2 text-start" scope="row">{row.number}</th>
                {[row.party, row.branch, amount, row.issuedOn, row.dueOn, t[row.state], row.documentId].map((value,index) =>
                  <td className="p-2" key={index}>{value}</td>)}
              </tr>;
            })}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
