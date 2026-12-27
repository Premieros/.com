import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PaymentPanel } from '@/features/pos/components/checkout/PaymentPanel';
import { ReceiptSettlementSummary } from '@/features/pos/components/checkout/ReceiptSettlementSummary';
import type { CartItem } from '@/lib/types';

vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({ lang: 'en', t: (key: string) => key }),
}));
vi.mock('@/features/pos/services/payment', () => ({
  clearArmedManualPaymentApproval: vi.fn(),
}));
vi.mock('@/features/pos/components/checkout/CashierDiscountApprovalCard', () => ({
  CashierDiscountApprovalCard: () => null,
}));

const noop = () => {};
const receipt = {
  invoice: 'INV-1', branchName: 'Pilot', items: [], subtotal: 20, discount: 0, tax: 0,
  total: 20, date: '2026-12-03T00:00:00Z', customerName: '',
};

it('previews only billable lines and requires the split allocation to match to the cent', () => {
  const onComplete = vi.fn();
  render(<PaymentPanel branchId="pilot" currentBranchName="Pilot" orderType="takeaway" activeTable={null}
    activeOrderNumber="42" activeOrderId="order" guestCount={null} onGuestCountChange={noop}
    customerId="" customers={[]} onCustomerChange={noop} discountType="amount" discountAmount={0}
    onDiscountTypeChange={noop} onDiscountAmountChange={noop} paymentMethod="cash"
    onPaymentMethodChange={noop} paidAmount={0} onPaidAmountChange={noop} subtotal={20}
    discountValue={0} taxAmount={0} total={20} change={0} completing={false} canComplete
    canEditOrder={false} onComplete={onComplete} onBack={noop} currency="EGP" orderNotes=""
    cart={[{ product: { id: 'new', name: 'Unsent addition' }, quantity: 1, unit_price: 30 } as CartItem]}
    checkoutItems={[{ name: 'Billable item', qty: 1, price: 20, total: 20 }]} />);
  expect(within(screen.getByTestId('pos-payment-receipt')).getByText('Billable item')).toBeVisible();
  expect(screen.queryByText('Unsent addition')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Back to order' })).toBeVisible();
  expect(screen.getByRole('spinbutton', { name: 'Amount entered' })).toBeVisible();
  fireEvent.click(screen.getByTestId('pos-payment-split-toggle'));
  expect(screen.getByTestId('pos-payment-split-toggle')).toHaveAttribute('aria-pressed', 'true');

  fireEvent.change(screen.getByTestId('pos-split-payment-cash'), { target: { value: '8' } });
  fireEvent.change(screen.getByTestId('pos-split-payment-card'), { target: { value: '11.99' } });
  const confirm = screen.getByTestId('pos-payment-confirm');
  expect(confirm).toBeDisabled();
  expect(within(screen.getByTestId('pos-payment-allocation')).getByText('0.01 EGP')).toBeVisible();

  fireEvent.change(screen.getByTestId('pos-split-payment-card'), { target: { value: '12.01' } });
  expect(confirm).toBeDisabled();
  expect(screen.getByText('Over: 0.01 EGP')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Remaining — card' }));
  expect(screen.getByTestId('pos-split-payment-card')).toHaveValue(12);
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  expect(onComplete).toHaveBeenCalledWith([
    { payment_method: 'cash', amount: 8 }, { payment_method: 'card', amount: 12 },
  ]);
  expect(onComplete).toHaveBeenCalledOnce();
});

it('shows collections and change for this invoice and itemizes returned payment methods', () => {
  const { rerender } = render(<ReceiptSettlementSummary receipt={{ ...receipt, paid: 50, change: 30 }}
    currency="EGP" lang="en" />);
  expect(screen.getByText('Collected for this invoice').nextElementSibling).toHaveTextContent('20.00 EGP');
  expect(screen.getByText('Change due to customer').nextElementSibling).toHaveTextContent('30.00 EGP');
  rerender(<ReceiptSettlementSummary receipt={{ ...receipt, paid: 0, change: 0, payments: [{ method: 'cash', amount: 8 }] }}
    currency="EGP" lang="ar" />);
  expect(screen.getByText('المتبقي على الفاتورة').nextElementSibling).toHaveTextContent('12.00 ج.م');
  expect(screen.getByText('نقدي').nextElementSibling).toHaveTextContent('8.00 ج.م');
});

it('suggests nearby cash tender amounts without completing or changing the invoice; no new shortcuts for card or split', () => {
  const onComplete = vi.fn();
  const amount = vi.fn();
  const props = {
    branchId:'pilot', currentBranchName:'Pilot', orderType:'takeaway' as const, activeTable:null,
    activeOrderNumber:'43', activeOrderId:'order', guestCount:null, onGuestCountChange:noop,
    customerId:'', customers:[], onCustomerChange:noop, discountType:'amount' as const, discountAmount:0,
    onDiscountTypeChange:noop, onDiscountAmountChange:noop, paymentMethod:'cash' as const,
    onPaymentMethodChange:noop, paidAmount:0, onPaidAmountChange:amount, subtotal:153.25,
    discountValue:0, taxAmount:0, total:153.25, change:0, completing:false, canComplete:true,
    canEditOrder:false, onComplete, onBack:noop, currency:'EGP', orderNotes:'', cart:[],
  };
  const view=render(<PaymentPanel {...props}/>);
  const choices=screen.getAllByTestId('pos-payment-cash-suggested');
  expect(choices.map(button=>button.textContent)).toEqual(['155.00 EGP','160.00 EGP','200.00 EGP']);
  expect(amount).not.toHaveBeenCalled();
  fireEvent.click(choices[0]);
  expect(amount).toHaveBeenCalledExactlyOnceWith(155);
  expect(onComplete).not.toHaveBeenCalled();
  expect(within(screen.getByTestId('pos-payment-allocation')).getByText('Invoice total').nextElementSibling).toHaveTextContent('153.25 EGP');
  view.rerender(<PaymentPanel {...props} paidAmount={155} change={1.75}/>);
  expect(screen.getByText('1.75 EGP')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'Exact'}));
  expect(amount).toHaveBeenLastCalledWith(153.25);
  view.rerender(<PaymentPanel {...props} paymentMethod="card"/>);
  expect(screen.queryByTestId('pos-payment-cash-suggested')).not.toBeInTheDocument();
  view.rerender(<PaymentPanel {...props}/>);
  fireEvent.click(screen.getByTestId('pos-payment-split-toggle'));
  expect(screen.queryByTestId('pos-payment-cash-suggested')).not.toBeInTheDocument();
  expect(onComplete).not.toHaveBeenCalled();
});
