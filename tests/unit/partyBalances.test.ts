// @vitest-environment node
import { expect, it } from 'vitest';
import { formatOpenBalance, sumOpenBalances } from '../../src/features/parties/openBalances';
import { businessDateISO } from '../../src/lib/businessTime';
import { aggregatePaymentMethods } from '../../src/features/reporting/numericIntegrity';

it('combines branch balances by supplier in cents', () => {
  expect(sumOpenBalances([
    [{ supplier_id: 'a', open_amount: 30.1 }],
    [{ supplier_id: 'a', open_amount: 40.2 }, { supplier_id: 'b', open_amount: 8 }],
  ])).toEqual({ a: 70.3, b: 8 });
  expect(() => sumOpenBalances([[{ supplier_id: 'a', open_amount: NaN }]])).toThrow();
});

it('includes the new Cairo day before UTC midnight', () => {
  expect(businessDateISO(new Date('2026-12-20T22:30:00Z'))).toBe('2026-12-21');
});

it('nets refunds and uses payment detail only once when available', () => {
  expect(aggregatePaymentMethods([
    { id: '1', paid_amount: 50, refunded_amount: 10, payment_method: 'cash' },
    { id: '2', paid_amount: 60, payment_method: 'split' },
  ], [
    { sale_id: '2', payment_method: 'card', amount: 50, refunded_amount: 5 },
    { sale_id: '2', payment_method: 'cash', amount: 10 },
  ])).toEqual([
    { branchId: '', method: 'cash', count: 2, total: 50 },
    { branchId: '', method: 'card', count: 1, total: 45 },
  ]);
});

it('combines customer balances across branches without dropping credits or other customers', () => {
  const groups = [
    [{ customer_id: 'a', open_amount: 100.3 }, { customer_id: 'b', open_amount: 12 }],
    [{ customer_id: 'a', open_amount: -20.1 }],
  ];
  expect(sumOpenBalances(groups)).toEqual({ a: 80.2, b: 12 });
  expect(sumOpenBalances(groups.reverse())).toEqual({ a: 80.2, b: 12 });
  expect(sumOpenBalances([[]])).toEqual({});
  expect(() => sumOpenBalances([[{ customer_id: '', open_amount: 8 }]])).toThrow();
});

it('distinguishes unavailable customer balances from verified zero and preserves cents', () => {
  expect(formatOpenBalance(null, 'EGP', 'en')).toBe('—');
  expect(formatOpenBalance(undefined, 'EGP', 'en')).toBe('—');
  expect(formatOpenBalance(NaN, 'EGP', 'en')).toBe('—');
  expect(formatOpenBalance(0, 'EGP', 'en')).toBe('0.00 EGP');
  expect(formatOpenBalance(80.25, 'EGP', 'en')).toBe('80.25 EGP');
  expect(formatOpenBalance(-20.10, 'EGP', 'en')).toBe('-20.10 EGP');
});
