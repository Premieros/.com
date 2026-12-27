import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, HandCoins } from 'lucide-react';
import { supabase } from '@/api';
import { Button } from '@/components/Button';
import { DataTable, type Column } from '@/components/DataTable';
import { DesignPageHeader, DesignSurface } from '@/components/design/DesignSurface';
import { DesignPanel } from '@/components/design/DesignPanel';
import { useToast } from '@/components/Toast';
import { useLanguage } from '@/context/LanguageContext';
import { useSettings } from '@/context/SettingsContext';
import { formatCurrency } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { useAuth } from '@/context/AuthContext';
import { businessDateISO } from '@/lib/businessTime';
import { employeeBalanceIndex } from '../lib/employeeBalanceSnapshot';

type EmployeeCustomer = {
  id: string;
  name: string;
  name_en: string | null;
  phone: string | null;
  email: string | null;
  branch_id: string;
  customer_type: 'employee';
};

type PartyStatementRow = {
  line_id: string;
  entry_date: string;
  entry_number: string | null;
  reference_type: string | null;
  reference_number: string | null;
  description: string | null;
  debit: number | string;
  credit: number | string;
};

type PartyStatement = {
  party_id: string;
  side: 'ar';
  rows: PartyStatementRow[];
};

type StatementRow = {
  id: string;
  occurred_at: string;
  kind: 'opening' | 'sale' | 'payment' | 'adjustment';
  reference: string | null;
  description: string;
  source: string | null;
  debit: number;
  credit: number;
  balance: number;
};

type Props = { customerId: string; branchId: string; onBack: () => void };

const OPENING_DATE = '2026-09-16';
const OPENING_OCCURRED_AT = '2026-09-16T00:00:00+03:00';

const dateText = (value: string, lang: string) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', {
  year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(value));

export function EmployeeReceivableDetailPage({ customerId, branchId, onBack }: Props) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const can = useCan();
  const { user, session } = useAuth();
  const { effectiveSettings } = useSettings();
  const { show } = useToast();
  const allowed = can('accounts.view') && !!user?.id && session?.user?.id === user.id;
  const scope = allowed && customerId && branchId ? JSON.stringify([user.id, branchId, customerId]) : '';
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const generation = useRef(0);
  const [result, setResult] = useState<{ scope: string; employee: EmployeeCustomer; rows: StatementRow[] }>();
  const [failedScope, setFailedScope] = useState('');
  const [pendingScope, setPendingScope] = useState('');
  const current = scope && result?.scope === scope ? result : undefined;
  const employee = current?.employee ?? null;
  const rows = useMemo(() => current?.rows ?? [], [current]);
  const loading = !!scope && pendingScope === scope;
  const currency = effectiveSettings(branchId || null)?.currency || 'EGP';

  const load = useCallback(async () => {
    const request = ++generation.current;
    const currentScope = scope;
    if (!currentScope) return;
    const isCurrent = () => generation.current === request && scopeRef.current === currentScope;
    setResult(undefined);
    setFailedScope('');
    setPendingScope(currentScope);
    try {
      const customerRes = await supabase
        .from('customers')
        .select('id,name,name_en,phone,email,branch_id,customer_type')
        .eq('id', customerId)
        .eq('branch_id', branchId)
        .eq('customer_type', 'employee')
        .maybeSingle();
      if (!isCurrent()) return;
      const customer = customerRes.data as EmployeeCustomer | null;
      if (customerRes.error || !customer || customer.id !== customerId || customer.branch_id !== branchId
        || customer.customer_type !== 'employee' || typeof customer.name !== 'string') throw new Error('INVALID_EMPLOYEE_ROSTER');
      const [balancesRes, statementRes] = await Promise.all([
        supabase.rpc('get_employee_receivable_balances', { p_branch_id: branchId, p_as_of: businessDateISO() }),
        supabase.rpc('get_party_statement', { p_branch_id: branchId, p_side: 'ar', p_party_id: customerId,
          p_from_date: OPENING_DATE, p_to_date: null }),
      ]);
      if (!isCurrent()) return;
      if (balancesRes.error || statementRes.error) throw new Error('EMPLOYEE_STATEMENT_UNAVAILABLE');
      const balance = employeeBalanceIndex(balancesRes.data).get(customerId);
      if (!balance) throw new Error('INCOMPLETE_EMPLOYEE_BALANCES');
      const currentBalance = balance.open_amount;
      const statement = statementRes.data as PartyStatement | null;
      if (!statement || statement.party_id !== customerId || statement.side !== 'ar' || !Array.isArray(statement.rows)) {
        throw new Error('INVALID_EMPLOYEE_STATEMENT');
      }
      const validAmount = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)))
        && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= Number.MAX_SAFE_INTEGER / 100;
      const seen = new Set<string>();
      const journalRows = statement.rows;
      for (const row of journalRows) {
        if (!row || typeof row.line_id !== 'string' || !row.line_id || seen.has(row.line_id)
          || typeof row.entry_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.entry_date)
          || !Number.isFinite(Date.parse(row.entry_date)) || !validAmount(row.debit) || !validAmount(row.credit)) throw new Error('INVALID_EMPLOYEE_STATEMENT');
        seen.add(row.line_id);
      }

      const journalNet = journalRows.reduce((sum, row) => sum + Number(row.debit) - Number(row.credit), 0);
      const openingBalance = Number((currentBalance - journalNet).toFixed(2));

      const movements: StatementRow[] = [{
        id: `opening-${customer.id}`,
        occurred_at: OPENING_OCCURRED_AT,
        kind: 'opening',
        reference: null,
        description: ar ? 'رصيد افتتاحي معتمد' : 'Approved opening balance',
        source: ar ? 'رصيد افتتاحي' : 'Opening balance',
        debit: openingBalance,
        credit: 0,
        balance: openingBalance,
      }];

      let running = openingBalance;
      for (const row of journalRows) {
        const debit = Number(row.debit);
        const credit = Number(row.credit);
        running = Number((running + debit - credit).toFixed(2));
        const refType = row.reference_type || '';
        const kind: StatementRow['kind'] = /payment/i.test(refType)
          ? 'payment'
          : /sale/i.test(refType)
            ? 'sale'
            : 'adjustment';
        movements.push({
          id: row.line_id,
          occurred_at: `${row.entry_date}T12:00:00+03:00`,
          kind,
          reference: row.reference_number || row.entry_number || null,
          description: row.description || (ar ? 'حركة ذمة' : 'Receivable movement'),
          source: row.reference_type || row.entry_number || null,
          debit,
          credit,
          balance: running,
        });
      }

      if (isCurrent()) setResult({ scope: currentScope, employee: customer, rows: movements });
    } catch {
      if (isCurrent()) {
        setFailedScope(currentScope);
        show(ar ? 'تعذر تحميل كشف الحساب المؤكد' : 'Verified statement unavailable', 'error');
      }
    } finally {
      if (isCurrent()) setPendingScope('');
    }
  }, [scope, customerId, branchId, show, ar]);

  useEffect(() => { void load(); return () => { generation.current += 1; }; }, [load]);

  const totals = useMemo(() => rows.reduce((acc, row) => ({
    debit: acc.debit + row.debit,
    credit: acc.credit + row.credit,
  }), { debit: 0, credit: 0 }), [rows]);
  const currentBalance = rows.length ? rows[rows.length - 1].balance : 0;

  const kindLabel = (kind: StatementRow['kind']) => {
    if (kind === 'opening') return ar ? 'رصيد افتتاحي' : 'Opening';
    if (kind === 'sale') return ar ? 'مبيعات آجلة' : 'Credit sale';
    if (kind === 'payment') return ar ? 'سداد' : 'Payment';
    return ar ? 'تسوية / حركة' : 'Adjustment';
  };

  const columns: Column<StatementRow>[] = [
    { key: 'date', header: ar ? 'التاريخ' : 'Date', render: (row) => dateText(row.occurred_at, lang) },
    { key: 'kind', header: ar ? 'نوع الحركة' : 'Type', render: (row) => kindLabel(row.kind) },
    { key: 'reference', header: ar ? 'رقم العملية / المرجع' : 'Transaction / Reference', render: (row) => row.reference || '-' },
    { key: 'description', header: ar ? 'البيان' : 'Description', render: (row) => row.description || '-' },
    { key: 'source', header: ar ? 'المصدر' : 'Source', render: (row) => row.source || '-' },
    { key: 'debit', header: ar ? 'مدين' : 'Debit', render: (row) => row.debit ? formatCurrency(row.debit, currency, lang) : '-' },
    { key: 'credit', header: ar ? 'دائن / مسدد' : 'Credit / Paid', render: (row) => row.credit ? formatCurrency(row.credit, currency, lang) : '-' },
    { key: 'balance', header: ar ? 'الرصيد بعد الحركة' : 'Running Balance', render: (row) => <span className="font-bold">{formatCurrency(row.balance, currency, lang)}</span> },
  ];

  const BackIcon = ar ? ArrowRight : ArrowLeft;
  return (
    <DesignSurface testId="employee-receivable-detail-page">
      <DesignPageHeader
        title={employee ? `${ar ? 'كشف حساب' : 'Statement'} — ${employee.name}` : (ar ? 'كشف حساب الموظف' : 'Employee Statement')}
        subtitle={employee ? [employee.phone, employee.email].filter(Boolean).join(' • ') : undefined}
        actions={<Button variant="secondary" size="sm" onClick={onBack}><BackIcon className="h-4 w-4" />{ar ? 'العودة لذمم الموظفين' : 'Back to receivables'}</Button>}
      />
      <div className="grid gap-3 md:grid-cols-3">
        <DesignPanel><p className="text-xs text-ui-muted">{ar ? 'إجمالي المدين' : 'Total Debit'}</p><p className="mt-1 text-xl font-black text-ui-danger">{current ? formatCurrency(totals.debit, currency, lang) : '—'}</p></DesignPanel>
        <DesignPanel><p className="text-xs text-ui-muted">{ar ? 'إجمالي المسدد / الدائن' : 'Total Credit / Paid'}</p><p className="mt-1 text-xl font-black text-ui-success">{current ? formatCurrency(totals.credit, currency, lang) : '—'}</p></DesignPanel>
        <DesignPanel><p className="text-xs text-ui-muted">{ar ? 'الرصيد الحالي' : 'Current Balance'}</p><p className="mt-1 flex items-center gap-2 text-xl font-black text-ui-text"><HandCoins className="h-5 w-5" />{current ? formatCurrency(currentBalance, currency, lang) : '—'}</p></DesignPanel>
      </div>
      {scope && failedScope === scope ? <DesignPanel><div role="alert" className="flex gap-3 items-center"><span>{ar ? 'تعذر تحميل كشف الحساب المؤكد' : 'Verified statement unavailable'}</span><Button onClick={() => void load()}>{ar ? 'إعادة المحاولة' : 'Retry'}</Button></div></DesignPanel> : <DesignPanel><DataTable columns={columns} data={rows} loading={loading || (!!scope && !current)} emptyMessage={ar ? 'لا توجد حركات لهذا الموظف' : 'No transactions for this employee'} /></DesignPanel>}
    </DesignSurface>
  );
}
