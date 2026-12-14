import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dailyCustomerStatement, resolveCustomerInvoice } from '@/features/accounting/customerStatement';
import type { PartyStatementRow } from '@/lib/types';

const m = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() }));
vi.mock('@/api', () => ({ supabase: { from: m.from } }));

const id = (n: string) => `12345678-1234-4123-8123-00000000000${n}`;
const row: PartyStatementRow = {
  line_id: 86, entry_date: '2026-12-12', entry_number: 'JE-1',
  reference_type: 'sale', reference_number: '#101', description: null, debit: 0.1, credit: 0, balance: 0.1,
};
const target = { row, branchId: id('2'), customerId: id('3') };

beforeEach(() => {
  vi.resetAllMocks();
  const builder = { select: m.select, eq: m.eq, maybeSingle: m.maybeSingle };
  m.from.mockReturnValue(builder);
  m.select.mockReturnValue(builder);
  m.eq.mockReturnValue(builder);
});

describe('customer statement parity', () => {
  it('totals each accounting day from posted cents, including collections', () => {
    const totals = dailyCustomerStatement([
      row,
      { ...row, entry_date: '2026-12-11', debit: 0.07, credit: 0.03 },
      { ...row, debit: 0.2, credit: 0.14 },
    ], 1);
    expect(totals).toEqual([
      { date: '2026-12-11', debit: 0.07, credit: 0.03, balance: 1.04 },
      { date: '2026-12-12', debit: 0.3, credit: 0.14, balance: 1.2 },
    ]);
  });

  it('resolves the durable journal reference under the exact customer, branch and accounting day', async () => {
    m.maybeSingle.mockResolvedValueOnce({ data: { entry: { reference_id: id('4') } }, error: null })
      .mockResolvedValueOnce({ data: { id: id('4') }, error: null });

    await expect(resolveCustomerInvoice(target)).resolves.toBe(id('4'));
    expect(m.from.mock.calls).toEqual([['journal_entry_lines'], ['sales']]);
    expect(m.eq.mock.calls).toEqual([
      ['id', '86'], ['customer_id', id('3')], ['entry.branch_id', id('2')],
      ['entry.entry_date', '2026-12-12'], ['entry.reference_type', 'sale'],
      ['id', id('4')], ['branch_id', id('2')], ['customer_id', id('3')], ['is_archived', false],
    ]);
  });

  it('does not search for invoices by a repeated visible invoice number', async () => {
    m.maybeSingle.mockResolvedValueOnce({ data: { entry: { reference_id: null } }, error: null });
    await expect(resolveCustomerInvoice(target)).resolves.toBeNull();
    expect(m.from.mock.calls).toEqual([['journal_entry_lines']]);
    expect(m.eq.mock.calls.flat()).not.toContain('#101');
  });

  it('fails closed when the sale is unavailable or outside the scoped customer access', async () => {
    m.maybeSingle.mockResolvedValueOnce({ data: { entry: { reference_id: id('4') } }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    await expect(resolveCustomerInvoice(target)).resolves.toBeNull();
  });

  it('accepts exact integer strings but rejects precision-lost JSON numbers and out-of-range IDs', async () => {
    m.maybeSingle.mockResolvedValue({ data: null, error: null });
    await resolveCustomerInvoice({ ...target, row: { ...row, line_id: '9223372036854775807' } });
    expect(m.eq).toHaveBeenCalledWith('id', '9223372036854775807');
    m.from.mockClear();
    for (const line_id of [Number.MAX_SAFE_INTEGER + 1, '9223372036854775808', '0', -1, id('1')]) {
      await expect(resolveCustomerInvoice({ ...target, row: { ...row, line_id } })).resolves.toBeNull();
    }
    expect(m.from).not.toHaveBeenCalled();
  });

  it('does not run a lookup for payments, malformed rows, or absent scope', async () => {
    await expect(resolveCustomerInvoice({ ...target, row: { ...row, reference_type: 'payment' } })).resolves.toBeNull();
    await expect(resolveCustomerInvoice({ ...target, row: { ...row, line_id: '#101' } })).resolves.toBeNull();
    await expect(resolveCustomerInvoice({ ...target, branchId: '' })).resolves.toBeNull();
    expect(m.from).not.toHaveBeenCalled();
  });
});
