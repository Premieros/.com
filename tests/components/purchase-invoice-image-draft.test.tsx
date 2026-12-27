import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PurchaseInvoiceImageDraft, type ScanCatalogItem } from '@/features/trade/components/PurchaseInvoiceImageDraft';
import { reviewInvoiceText, verifyInvoiceImage } from '@/features/trade/services/purchaseInvoiceOcr';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/features/trade/services/purchaseInvoiceOcr', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/trade/services/purchaseInvoiceOcr')>();
  return { ...actual, readPurchaseInvoiceImage: read };
});
const catalog: ScanCatalogItem[] = [
  { key: 'raw:sugar', type: 'raw', id: 'sugar', name: 'سكر', units: ['kg','جم'] },
  { key: 'product:box', type: 'product', id: 'box', name: 'Box', units: [] },
];
afterEach(() => { cleanup(); read.mockReset(); });
const photo = new File(['synthetic image'], 'invoice.png', { type: 'image/png' });

it('preserves OCR suggestions as unapproved and excludes totals or ambiguous numbers', () => {
  const rows = reviewInvoiceText('سكر ٢ ٢٥٫٠٠\nإجمالي 2 50\nSKU 12345 2 19.50\nBox 3 4.00');
  expect(rows[0]).toMatchObject({ quantity: '2', price: '25.00', name: 'سكر' });
  expect(rows[1]).toMatchObject({ quantity: '', price: '' });
  expect(rows[2]).toMatchObject({ quantity: '', price: '' });
  expect(rows[3]).toMatchObject({ quantity: '3', price: '4.00' });
  expect(() => verifyInvoiceImage(new File(['x'],'bad.pdf',{type:'application/pdf'}))).toThrow('OCR_INVALID_IMAGE');
});
it('does not create or append anything until user selects a branch item and confirms quantity, price and unit', async () => {
  read.mockResolvedValue({ text: 'سكر 2 25.00\nTOTAL 50', confidence: 92 });
  const append = vi.fn().mockReturnValue(true);
  render(<PurchaseInvoiceImageDraft lang="ar" catalog={catalog} onAppend={append} />);
  fireEvent.click(screen.getByRole('button',{name:'قراءة فاتورة من صورة'}));
  fireEvent.change(screen.getByLabelText('صورة الفاتورة'),{target:{files:[photo]}});
  fireEvent.click(screen.getByRole('button',{name:'اقرأ الصورة'}));
  await screen.findByRole('button',{name:'سكر 2 25.00'});
  expect(append).not.toHaveBeenCalled();
  const approve = screen.getByRole('button',{name:'اعتماد البند وإضافته للمسودة فقط'});
  expect(approve).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'سكر 2 25.00'}));
  expect(screen.getByLabelText('الكمية')).toHaveValue(2);
  expect(screen.getByLabelText('سعر الوحدة')).toHaveValue(25);
  expect(screen.getByLabelText('اختر الصنف المطابق')).toHaveValue('');
  expect(approve).toBeDisabled();
  fireEvent.change(screen.getByLabelText('اختر الصنف المطابق'),{target:{value:'raw:sugar'}});
  expect(approve).toBeDisabled();
  fireEvent.change(screen.getByLabelText('الوحدة المؤكدة'),{target:{value:'kg'}});
  expect(approve).toBeEnabled();
  fireEvent.click(approve);
  expect(append).toHaveBeenCalledExactlyOnceWith({line_type:'raw',product_id:'',raw_material_id:'sugar',quantity:2,unit_cost:25,unit_name:'kg'});
  expect(screen.getByText('أضيف البند للمسودة فقط. راجع الإجمالي ثم احفظ الفاتورة بنفسك.')).toBeInTheDocument();
  expect(approve).toBeDisabled();
  expect(screen.getByRole('button',{name:/سكر 2 25.00.*أضيف للمسودة/})).toBeDisabled();
});
it('fails closed for an unavailable catalog entry and aborts late OCR when a branch form unmounts', async () => {
  let resolve!: (value:{text:string;confidence:number})=>void;
  read.mockImplementation(() => new Promise(r => { resolve = r; }));
  const append=vi.fn();
  const view=render(<PurchaseInvoiceImageDraft lang="ar" catalog={catalog} onAppend={append} />);
  fireEvent.click(screen.getByRole('button',{name:'قراءة فاتورة من صورة'}));
  fireEvent.change(screen.getByLabelText('صورة الفاتورة'),{target:{files:[photo]}});
  fireEvent.click(screen.getByRole('button',{name:'اقرأ الصورة'}));
  const signal=read.mock.calls[0][1] as AbortSignal;
  view.unmount(); expect(signal.aborted).toBe(true);
  await act(async()=>resolve({text:'سكر 2 25',confidence:92}));
  expect(append).not.toHaveBeenCalled();
});
