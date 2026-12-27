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

async function waited(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

it('adds consecutive suffix-free reads with no intervening key, and suppresses late suffixes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    mocks.readModifiers.mockResolvedValue(plainOptions);
    render(<Cashier products={[mixedBarcodeProduct]} capture/>);
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    for (const [index, suffix] of ['', 'Enter', 'Tab'].entries()) {
      emitKeys(button, mixedBarcodeProduct.barcode);
      await waited(99);
      expect(add).toHaveBeenCalledTimes(index);
      await waited(2);
      expect(screen.getByTestId('qty')).toHaveTextContent(String(index + 1));
      await waited(30);
      if (suffix) expect(fireEvent.keyDown(button, { key: suffix })).toBe(false);
      expect(add).toHaveBeenCalledTimes(index + 1);
    }
    button.remove();
  } finally { vi.useRealTimers(); }
});

it('adds suffix-free scans into the focused search while preserving slow typed exact text', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    mocks.readModifiers.mockResolvedValue(plainOptions);
    render(<Cashier products={[mixedBarcodeProduct]} capture/>);
    const input = screen.getAllByLabelText('Search or scan barcode')[1];
    input.focus();
    let typed = '';
    for (const key of mixedBarcodeProduct.barcode) {
      emitKeys(input, key);
      typed += key;
      fireEvent.change(input, { target: { value: typed } });
      await waited(75);
    }
    await waited(125);
    expect(add).not.toHaveBeenCalled();
    expect(input).toHaveValue(mixedBarcodeProduct.barcode);

    fireEvent.change(input, { target: { value: '' } });
    emitKeys(input, mixedBarcodeProduct.barcode);
    fireEvent.change(input, { target: { value: mixedBarcodeProduct.barcode } });
    await waited(101);
    expect(add.mock.calls).toEqual([[mixedBarcodeProduct, 1]]);
    expect(input).toHaveValue('');
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(add).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it('does not guess a prefix, duplicate, or unknown code and drops pending scans if checkout opens', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const longer = { ...mixedBarcodeProduct, id: 'longer', barcode: mixedBarcodeProduct.barcode + 'X' };
    const view = render(<Cashier products={[mixedBarcodeProduct, longer]} capture/>);
    const target = document.body;
    emitKeys(target, mixedBarcodeProduct.barcode);
    await waited(110);
    emitKeys(target, 'LAGR00C14AXXXX');
    await waited(110);
    expect(add).not.toHaveBeenCalled();

    view.rerender(<Cashier products={[mixedBarcodeProduct, {...mixedBarcodeProduct, id: 'duplicate'}]} capture/>);
    emitKeys(target, mixedBarcodeProduct.barcode);
    await waited(110);
    expect(add).not.toHaveBeenCalled();

    view.rerender(<Cashier products={[mixedBarcodeProduct]} capture/>);
    emitKeys(target, mixedBarcodeProduct.barcode);
    view.rerender(<Cashier products={[mixedBarcodeProduct]} capture scope={null}/>);
    await waited(110);
    expect(add).not.toHaveBeenCalled();
    expect(mocks.readModifiers).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('consumes a suffix near the quiet boundary only once and preserves required options or closed shift', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    mocks.readModifiers.mockResolvedValue({ data: {success: true, groups: [{min_selections: 1, options: []}]}, error: null });
    const view = render(<Cashier products={[mixedBarcodeProduct]} capture/>);
    emitKeys(document.body, mixedBarcodeProduct.barcode);
    await waited(80);
    expect(fireEvent.keyDown(document.body, { key: 'Enter' })).toBe(false);
    await waited(100);
    expect(configure).toHaveBeenCalledExactlyOnceWith(mixedBarcodeProduct);
    expect(add).not.toHaveBeenCalled();
    view.rerender(<Cashier products={[mixedBarcodeProduct]} capture shiftOpen={false}/>);
    emitKeys(document.body, mixedBarcodeProduct.barcode);
    await waited(101);
    expect(mocks.readModifiers).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('drops the old barcode when the catalog changes during its pending lookup but accepts the new barcode', async () => {
  let finishPrevious!: (value: typeof plainOptions) => void;
  mocks.readModifiers.mockImplementationOnce(() => new Promise(r => { finishPrevious = r; })).mockResolvedValue(plainOptions);
  const view = render(<Cashier/>);
  submit(product.barcode!);
  const updated = { ...product, barcode: 'NEWBARCODE1234' };
  view.rerender(<Cashier products={[updated]}/>);
  submit(updated.barcode);
  await act(async () => {});
  expect(add.mock.calls).toEqual([[updated, 1]]);
  await act(async () => finishPrevious(plainOptions));
  expect(add).toHaveBeenCalledOnce();
  expect(mocks.show).toHaveBeenCalledWith(expect.stringContaining('barcode changed'), 'warning');
});

it('shows Arabic and English catalogue suggestions without adding or configuring an item',()=>{
  const rice={...product,id:'rice',name:'أَرُزّ بسمتى',name_en:'Basmati rice',sku:'RICE-01'};
  const water={...other,id:'water2',name:'مياه',name_en:'Water',sku:'WATER'};
  render(<Cashier products={[water,rice]}/>);
  const input=screen.getAllByLabelText('Search or scan barcode')[1];
  fireEvent.change(input,{target:{value:'ارز بسمتي'}});
  expect(screen.getByTestId('pos-product-card-rice')).toBeInTheDocument();
  expect(screen.queryByTestId('pos-product-card-water2')).not.toBeInTheDocument();
  fireEvent.change(input,{target:{value:'rice basmati'}});
  expect(screen.getByTestId('pos-product-card-rice')).toBeInTheDocument();
  expect(add).not.toHaveBeenCalled();expect(configure).not.toHaveBeenCalled();
  expect(mocks.readModifiers).not.toHaveBeenCalled();
});
