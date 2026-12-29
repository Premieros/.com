import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PosOrderHeaderBar } from '@/features/pos/components/order/PosOrderHeaderBar';

const fixture = vi.hoisted(() => ({ lang: 'en', canPay: true, canPrint: true, canPrintKitchen:true }));
vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({ lang: fixture.lang, t: (key: string) => key }),
}));
vi.mock('@/features/pos/hooks/usePosPermissions', () => ({
  usePosPermissions: () => ({ canSendKitchen: true, canPay: fixture.canPay, canPrint: fixture.canPrint, canPrintKitchen:fixture.canPrintKitchen }),
}));

const noop = () => {};
const props = {
  orderNumber: null, orderId: null, activeTable: null, orderType: 'takeaway' as const,
  branchName: 'Pilot', itemsCount: 1, canPrintReceipt: true, canModifyOrder: true,
  total: 20, currency: 'EGP', createdAt: null, kitchenSends: [], kitchenSending: false,
  completing: false, hasUnsentItems: false, onOpenCustomer: noop, onHoldOrder: noop,
  onSendKitchen: noop, onPrint: noop, onPay: noop,
};
const sent = [{
  id: 'send', branch_id: 'pilot', order_id: 'order', order_item_id: 'item',
  sent_at: '2026-12-03T10:00:00Z', sent_by: null, sent_quantity: 1,
}];

it('distinguishes saving, kitchen recording and queue acceptance with permission-gated actions', () => {
  const { rerender } = render(<PosOrderHeaderBar {...props} />);
  const status = () => within(screen.getByRole('status'));
  expect(screen.getByText('Branch: Pilot')).toBeVisible();
  expect(status().getByText('Unsaved order')).toBeVisible();
  expect(status().getByText('Awaiting kitchen send')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Pay' })).not.toBeInTheDocument();

  rerender(<PosOrderHeaderBar {...props} orderId="order" orderNumber="12" kitchenSends={sent}
    kitchenDispatch={{ status: 'partial', failed_stations: ['bar'], missing_station_items: 1,
      stations: [{ station_code: 'kitchen', item_count: 1, state: 'queued' }] }} />);
  expect(screen.getByText('#12')).toBeVisible();
  expect(status().getByText('Saved order')).toBeVisible();
  expect(status().getByText('Kitchen send recorded')).toBeVisible();
  expect(status().getByText('Stations queued: 1')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Print dispatch incomplete — Failed stations: bar — Items without a station: 1');
  expect(screen.getByRole('button', { name: 'Print' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Pay' })).toBeVisible();

  fixture.lang = 'ar';
  fixture.canPrint = false;
  rerender(<PosOrderHeaderBar {...props} orderId="order" kitchenSends={sent} hasUnsentItems />);
  expect(status().getByText('إضافات بانتظار الإرسال')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'طباعة' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'دفع' })).toBeVisible();
});


it('exposes station-specific manual printing only to permitted operators', () => {
  fixture.lang='en';fixture.canPrintKitchen=true;
  const print=vi.fn();
  const {rerender}=render(<PosOrderHeaderBar {...props} orderId="order" manualKitchenStations={['kitchen','bar']} onPrintKitchenStation={print}/>);
  fireEvent.click(screen.getByRole('button',{name:'Print station: kitchen'}));
  expect(print).toHaveBeenCalledExactlyOnceWith('kitchen');
  expect(screen.getByRole('button',{name:'Print station: bar'})).toBeVisible();
  fixture.canPrintKitchen=false;
  rerender(<PosOrderHeaderBar {...props} orderId="order" manualKitchenStations={['kitchen','bar']} onPrintKitchenStation={print}/>);
  expect(screen.queryByRole('button',{name:'Print station: kitchen'})).not.toBeInTheDocument();
});
