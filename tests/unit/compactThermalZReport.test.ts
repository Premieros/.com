import { describe, expect, it, vi } from 'vitest';
import { formatCurrency } from '@/lib/format';
import {
  buildA4ZReportHtml, buildThermalZReportHtml, buildThermalZReportText, type ShiftClosingSummary,
} from '@/features/trade/services/shiftClosingReport';

vi.mock('@/api', () => ({ supabase: {} }));

const summary: ShiftClosingSummary = {
  shiftId: 'shift-12345678', branchId: 'b', branchName: 'Test branch', cashierName: 'Cashier',
  openedAt: '2026-10-15T09:00:00Z', closedAt: '2026-10-15T16:27:00Z',
  openingAmount: 100, expectedAmount: 350, actualAmount: 345, difference: -5, notes: null,
  totalInvoices: 2, grossSales: 300, totalDiscounts: 0, returns: 0, voids: 0, expenses: 50,
  netRevenue: 250, totalTaxes: 0, netSales: 300, avgTicket: 150,
  orderTypes: [], paymentMethods: [{ method: 'cash', label: 'Cash', count: 2, total: 300 }],
  productsSold: [{ productId: 'product-1', productName: 'UNIQUE-PRODUCT', quantity: 2, unitName: 'piece', total: 40 }],
  ingredientsConsumed: [{ materialId: 'ingredient-1', materialName: 'UNIQUE-INGREDIENT', quantity: 1,
    unit: 'kg', actualQuantity: 1, estimatedQuantity: 0, actualCost: 20, estimatedCost: 0, displayedCost: 20 }],
  expenseDetails: [{ expenseId: 'e1', category: 'other', description: 'UNIQUE-EXPENSE', amount: 50,
    paymentMethod: 'cash', expenseDate: '2026-10-15', notes: null, createdAt: '2026-10-15T10:00:00Z',
    createdBy: 'u1', createdByName: 'Cashier' }],
  salesDetails: [{ saleId: 's1', invoiceNumber: 'UNIQUE-INVOICE', userId: 'u1', userName: 'Cashier',
    subtotal: 300, discountAmount: 0, taxAmount: 0, total: 300, paidAmount: 300, refundedAmount: 0,
    paymentMethod: 'cash', payments: [{ method: 'cash', amount: 300 }], orderType: 'dine_in',
    createdAt: '2026-10-15T10:00:00Z' }],
};

describe('compact Premier thermal Z report', () => {
  it.each(['ar', 'en'] as const)('keeps financial HTML and A4 detail in %s', (lang) => {
    const html = buildThermalZReportHtml(summary, 'EGP', lang);
    const text = buildThermalZReportText(summary, 'EGP', lang);
    const a4 = buildA4ZReportHtml(summary, 'EGP', lang);

    for (const output of [html, text]) {
      expect(output).not.toContain('UNIQUE-PRODUCT');
      expect(output).not.toContain('UNIQUE-INGREDIENT');
    }
    expect(html).toContain('UNIQUE-INVOICE');
    expect(html).toContain('UNIQUE-EXPENSE');
    expect(html).toContain(lang === 'ar' ? 'طرق الدفع' : 'PAYMENT METHODS');
    for (const amount of [summary.netSales, summary.expenses, summary.expectedAmount, summary.actualAmount, summary.difference]) {
      expect(html).toContain(formatCurrency(amount, 'EGP', lang));
    }
    expect(a4).toContain('UNIQUE-PRODUCT');
    expect(a4).toContain('UNIQUE-INGREDIENT');
  });

  it('does not lengthen either thermal format when inventory details grow', () => {
    const large = {
      ...summary,
      productsSold: Array(500).fill(summary.productsSold[0]),
      ingredientsConsumed: Array(500).fill(summary.ingredientsConsumed[0]),
    };
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-15T17:00:00Z'));
    try {
      expect(buildThermalZReportHtml(large)).toBe(buildThermalZReportHtml(summary));
      expect(buildThermalZReportText(large)).toBe(buildThermalZReportText(summary));
    } finally {
      vi.useRealTimers();
    }
  });
});
