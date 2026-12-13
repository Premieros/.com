import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProductBrowser } from '@/features/pos/components/catalog/ProductBrowser';
import type { Product } from '@/lib/types';

const mocks = vi.hoisted(() => ({ readModifiers: vi.fn(), show: vi.fn() }));
vi.mock('@/api', () => ({ catalog: { getProductModifiers: mocks.readModifiers }, supabase: {} }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (s: string) => s }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => false }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mocks.show }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/features/catalog/components/ProductImage', () => ({ ProductImage: () => null }));
vi.mock('@/features/catalog/components/ProductImageAdjustModal', () => ({ ProductImageAdjustModal: () => null }));
vi.mock('@/features/catalog/services/productImages', () => ({ uploadProductImage: vi.fn() }));
vi.mock('@/core/offline/invalidatePosCatalogCache', () => ({ invalidatePosCatalogCache: vi.fn() }));
vi.mock('@/features/pos/components/catalog/MobileStationCategories', () => ({ MobileStationCategories: () => null }));
vi.mock('@/components/ScrollableCardStrip', () => ({
  ScrollableCardStrip: ({children}: {children: React.ReactNode}) => children,
}));

const product = { id: 'water', name: 'Water', barcode: '001234567890', sku: 'BOTTLE', sale_price: 10, branch_id: 'la-grill' } as Product;
const other = { ...product, id: 'wrong', name: 'Wrong product', barcode: '1234567890', sku: product.barcode };
const add = vi.fn();
const configure = vi.fn();

function Cashier({ scope = 'la-grill:open-order', capture = false, shiftOpen = true, restaurant = true, products = [product, other] }: {
  scope?: string | null; capture?: boolean; shiftOpen?: boolean; restaurant?: boolean; products?: Product[];
}) {
  const [search, setSearch] = useState('');
  const [quantity, setQuantity] = useState(0);
  return <><output data-testid="qty">{quantity}</output><ProductBrowser products={products} categories={[]} search={search} selectedCategory=""
    currency="EGP" hasBranch canModifyOrder shiftChecked shiftOpen={shiftOpen} barcodeScope={scope} barcodeCaptureEnabled={capture}
    onSearch={setSearch} onSelectCategory={() => {}} onAddToCart={(item, increment = 1) => { add(item, increment); setQuantity(q => q + increment); }}
    onConfigureProduct={restaurant ? configure : undefined}/></>;
}

function submit(code: string, repeat = false) {
  const input = screen.getAllByLabelText('Search or scan barcode')[1];
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: 'Enter', repeat });
  return input;
}
const plainOptions = { data: {success: true, groups: []}, error: null };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('adds exact barcode to open mixed order and each repeat increments once with autofocus off', async () => {
  mocks.readModifiers.mockResolvedValue(plainOptions);
  render(<Cashier/>);
  for (let quantity = 1; quantity <= 3; quantity++) {
    const input = submit('٠٠١٢٣٤٥٦٧٨٩٠');
    await act(async () => {});
    expect(input).toHaveValue('');
    expect(screen.getByTestId('qty')).toHaveTextContent(String(quantity));
  }
  expect(add.mock.calls).toEqual([[product, 1], [product, 1], [product, 1]]);
  expect(configure).not.toHaveBeenCalled();
});

it('queues three fast reads but ignores held Enter, and groups them as three units', async () => {
  let resolve!: (value: typeof plainOptions) => void;
  mocks.readModifiers.mockImplementation(() => new Promise(r => { resolve = r; }));
  render(<Cashier/>);
  submit(product.barcode!);
  submit(product.barcode!);
  submit(product.barcode!, true);
  submit(product.barcode!);
  await act(async () => resolve(plainOptions));
  expect(add.mock.calls).toEqual([[product, 3]]);
  expect(mocks.readModifiers).toHaveBeenCalledOnce();
});

it('does not modify an order after checkout, order switch, or scope change', async () => {
  let resolve!: (value: typeof plainOptions) => void;
  mocks.readModifiers.mockImplementation(() => new Promise(r => { resolve = r; }));
  const view = render(<Cashier/>);
  submit(product.barcode!);
  view.rerender(<Cashier scope={null}/>);
  await act(async () => resolve(plainOptions));
  expect(add).not.toHaveBeenCalled();
});

it('preserves required choices, rejects ambiguous codes, and describes closed shift', async () => {
  mocks.readModifiers.mockResolvedValue({ data: {success: true, groups: [{min_selections: 1, options: []}]}, error: null });
  const view = render(<Cashier/>);
  submit(product.barcode!);
  await act(async () => {});
  expect(configure).toHaveBeenCalledWith(product);
  view.rerender(<Cashier products={[product, {...other, barcode: product.barcode}]}/>);
  submit(product.barcode!);
  expect(mocks.show).toHaveBeenLastCalledWith(expect.stringContaining('multiple items'), 'error');
  view.rerender(<Cashier shiftOpen={false}/>);
  submit(product.barcode!);
  expect(mocks.show).toHaveBeenLastCalledWith(expect.stringContaining('Open a shift'), 'warning');
  expect(add).not.toHaveBeenCalled();
});

it('captures complete numeric bursts outside inputs only in opted-in mode, without activating focused buttons', () => {
  render(<Cashier capture restaurant={false}/>);
  const button = document.createElement('button');
  document.body.append(button);
  button.focus();
  const scan = () => {
    for (const key of product.barcode!) fireEvent.keyDown(button, { key });
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(false);
  };
  scan(); scan(); scan();
  expect(add.mock.calls).toEqual([[product, 1], [product, 1], [product, 1]]);
  button.remove();
});

const mixedBarcodeProduct = { ...product, barcode: 'LAGR00C14ABC27' };
function emitKeys(target: HTMLElement, value: string) {
  for (const key of value) {
    if (/^[A-Z]$/.test(key)) fireEvent.keyDown(target, { key: 'Shift', shiftKey: true });
    fireEvent.keyDown(target, { key });
  }
}

it('routes La Grill shaped mixed codes from a focused button with Enter or Tab suffixes', async () => {
  mocks.readModifiers.mockResolvedValue(plainOptions);
  render(<Cashier products={[mixedBarcodeProduct]} capture/>);
  const button = document.createElement('button');
  document.body.append(button);
  button.focus();
  for (const [index, suffix] of ['Enter', 'Tab', 'Enter'].entries()) {
    emitKeys(button, mixedBarcodeProduct.barcode);
    expect(fireEvent.keyDown(button, { key: suffix })).toBe(false);
    await act(async () => {});
    expect(screen.getByTestId('qty')).toHaveTextContent(String(index + 1));
  }
  emitKeys(button, 'HelloWorld');
  expect(fireEvent.keyDown(button, { key: 'Tab' })).toBe(true);
  expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
  expect(add.mock.calls).toEqual([
    [mixedBarcodeProduct, 1],
    [mixedBarcodeProduct, 1],
    [mixedBarcodeProduct, 1],
  ]);
  button.remove();
});

it('accepts an exact Tab-suffixed scan in the focused search even without global capture', async () => {
  mocks.readModifiers.mockResolvedValue(plainOptions);
  render(<Cashier products={[mixedBarcodeProduct]}/>);
  const input = screen.getAllByLabelText('Search or scan barcode')[1];
  const type = (value: string) => {
    emitKeys(input, value);
    fireEvent.change(input, { target: { value } });
  };
  type('ordinary search');
  expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true);
  type(mixedBarcodeProduct.barcode);
  expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true);
  type(mixedBarcodeProduct.barcode);
  expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false);
  await act(async () => {});
  expect(add.mock.calls).toEqual([[mixedBarcodeProduct, 1]]);
  expect(input).toHaveValue('');
});

it('does not capture a mixed scan in payment/order modals or another editable field', async () => {
  const view = render(<><input aria-label="Payment amount"/><Cashier products={[mixedBarcodeProduct]} capture scope={null}/></>);
  const amount = screen.getByLabelText('Payment amount');
  emitKeys(amount, mixedBarcodeProduct.barcode);
  expect(fireEvent.keyDown(amount, { key: 'Enter' })).toBe(true);
  view.rerender(<><input aria-label="Payment amount"/><Cashier products={[mixedBarcodeProduct]} capture/></>);
  emitKeys(amount, mixedBarcodeProduct.barcode);
  expect(fireEvent.keyDown(amount, { key: 'Tab' })).toBe(true);
  expect(add).not.toHaveBeenCalled();
});
