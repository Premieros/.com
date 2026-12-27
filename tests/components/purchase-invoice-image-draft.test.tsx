import {webcrypto} from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, within,waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PurchaseInvoiceImageDraft, type ScanCatalogItem } from '@/features/trade/components/PurchaseInvoiceImageDraft';
import { reviewInvoiceText, verifyInvoiceImage } from '@/features/trade/services/purchaseInvoiceOcr';
import { parseImageReviewRows } from '@/lib/ocr/imageReviewRows';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ocr/localImageOcr', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/ocr/localImageOcr')>();
  return { ...actual, readLocalImage: read };
});
const catalog: ScanCatalogItem[] = [
  { key: 'raw:sugar', type: 'raw', id: 'sugar', name: 'سكر', units: ['kg','جم'],code:'SUGAR' },
  { key: 'product:box', type: 'product', id: 'box', name: 'Box', units: [],code:'BOX' },
];
beforeEach(()=>{vi.stubGlobal('crypto',webcrypto);});
afterEach(() => { cleanup(); read.mockReset();vi.unstubAllGlobals(); });
const photo = new File(['synthetic image'], 'invoice.png', { type: 'image/png' });
Object.defineProperty(photo,'arrayBuffer',{value:async()=>new TextEncoder().encode('synthetic image').buffer});

it('parses clear quantities/prices/codes/units, excludes totals; leaves ambiguity editable', () => {
  const rows = reviewInvoiceText('سكر ٢ ٢٥٫٠٠\nإجمالي 2 50\nSKU 001234 2 19.50\nBox 3 kg 4.00\nTea 3 4.00 12.00\nWrong 2 30 50');
  expect(rows[0]).toMatchObject({ quantity: '2', price: '25.00', name: 'سكر',kind:'item' });
  expect(rows[1]).toMatchObject({ quantity: '', price: '',kind:'summary' });
  expect(rows[2]).toMatchObject({ quantity:'2',price:'19.50',code:'001234',kind:'item' });
  expect(rows[3]).toMatchObject({ quantity:'3',price:'4.00',unit:'kg' });
  expect(rows[4]).toMatchObject({ quantity:'3',price:'4.00',name:'tea' });
  expect(rows[5]).toMatchObject({ quantity:'',price:'',kind:'unresolved' });
  expect(reviewInvoiceText('Sugar 2 kg 12 24')[0]).toMatchObject({name:'sugar',quantity:'2',unit:'kg',price:'12',kind:'item'});
  expect(reviewInvoiceText('Sugar 2 kg 12 25')[0]).toMatchObject({name:'sugar',quantity:'',unit:'kg',price:'',kind:'unresolved'});
  expect(reviewInvoiceText('SKU A7 Sugar 2 12 25')[0]).toMatchObject({code:'a7',name:'sugar',quantity:'',price:'',kind:'unresolved'});
  expect(reviewInvoiceText('SKU A7 Sugar 2 12 24')[0]).toMatchObject({code:'a7',name:'sugar',quantity:'2',price:'12',kind:'item'});
  expect(parseImageReviewRows('Code W123 7 kg','stock_count').rows[0]).toMatchObject({code:'w123',quantity:'7',unit:'kg',price:''});
  expect(parseImageReviewRows('Box 45 piece','catalog').rows[0]).toMatchObject({name:'box',price:'45',quantity:'',unit:'piece'});
  expect(parseImageReviewRows(Array.from({length:205},()=> 'Box 1 1').join('\n'),'purchase').omitted).toBe(5);
  expect(() => verifyInvoiceImage(new File(['x'],'bad.pdf',{type:'application/pdf'}))).toThrow('OCR_INVALID_IMAGE');
});

async function openScan(text:string){
  read.mockResolvedValue({text,confidence:92});
  fireEvent.click(screen.getByRole('button',{name:'قراءة فاتورة من صورة'}));
  fireEvent.change(screen.getByLabelText('صورة الفاتورة'),{target:{files:[photo]}});
  fireEvent.click(screen.getByRole('button',{name:'اقرأ الصورة'}));
  await screen.findByTestId('ocr-review-grid');
}
it('reviews all rows together, never silently omits missing values or auto-appends, and appends one atomic batch',async()=>{
 const append=vi.fn().mockReturnValue(true);
 render(<PurchaseInvoiceImageDraft lang="ar" catalog={catalog} onAppendMany={append}/>);
 await openScan('سكر 2 25.00\nBox 3 4.00\nWrong 2 30 50\nTOTAL 62');
 const first=within(screen.getByTestId('ocr-review-row-0')), second=within(screen.getByTestId('ocr-review-row-1')),bad=within(screen.getByTestId('ocr-review-row-2'));
 expect(first.getByLabelText('الكمية')).toHaveValue(2);expect(first.getByLabelText('سعر الوحدة')).toHaveValue(25);
 expect(second.getByLabelText('الكمية')).toHaveValue(3);expect(second.getByLabelText('سعر الوحدة')).toHaveValue(4);
 expect(append).not.toHaveBeenCalled();
 const approve=screen.getByRole('button',{name:'اعتماد المحدد وإضافته للمسودة فقط'});
 expect(approve).toBeDisabled();
 // Exact matches are mere visible suggestions; missing units must be confirmed.
 expect(first.getByLabelText('اختر الصنف المطابق')).toHaveValue('raw:sugar');
 fireEvent.change(first.getByLabelText('الوحدة'),{target:{value:'kg'}});
 fireEvent.change(second.getByLabelText('الوحدة'),{target:{value:'piece'}});
 expect(approve).toBeDisabled(); // unresolved row must be completed or explicitly excluded
 fireEvent.click(bad.getByRole('checkbox'));
 expect(approve).toBeEnabled();
 fireEvent.click(approve);
 expect(append).toHaveBeenCalledExactlyOnceWith([
  {line_type:'raw',product_id:'',raw_material_id:'sugar',quantity:2,unit_cost:25,unit_name:'kg'},
  {line_type:'product',product_id:'box',raw_material_id:'',quantity:3,unit_cost:4,unit_name:'piece'},
 ]);
 expect(approve).toBeDisabled();expect(screen.getByText(/أضيفت البنود المحددة للمسودة فقط/)).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'صورة أخرى'}));
 fireEvent.change(screen.getByLabelText('صورة الفاتورة'),{target:{files:[photo]}});
 fireEvent.click(screen.getByRole('button',{name:'اقرأ الصورة'}));
 await screen.findByText(/أضيفت بنود من هذه الصورة من قبل/);
 expect(read).toHaveBeenCalledTimes(1);
});
it('offers explicit coding only for an allowed missing item, and does not guess an unclear field',async()=>{
 const create=vi.fn().mockResolvedValue({key:'product:new',type:'product',id:'new',name:'New item',units:['piece'],code:'00123'});
 const append=vi.fn().mockReturnValue(true);
 render(<PurchaseInvoiceImageDraft lang="ar" catalog={catalog} onAppendMany={append} canCreateProduct onCreate={create}/>);
 await openScan('SKU 00123 2 19.50');
 const row=within(screen.getByTestId('ocr-review-row-0'));
 expect(row.getByLabelText('اختر الصنف المطابق')).toHaveValue('');
 fireEvent.click(row.getByRole('button',{name:'تكويد صنف جديد'}));
 const form=within(screen.getByTestId('ocr-create-item'));
 expect(create).not.toHaveBeenCalled();
 expect(form.getByLabelText('الكود الجديد')).toHaveValue('00123');
 fireEvent.change(form.getByLabelText('الاسم الجديد'),{target:{value:'New item'}});
 fireEvent.change(form.getByLabelText('وحدة المنتج'),{target:{value:'piece'}});
 fireEvent.change(form.getByLabelText('سعر البيع (وليس الشراء)'),{target:{value:'30'}});
 fireEvent.click(form.getByRole('button',{name:'إنشاء الصنف وربطه'}));
 await waitFor(()=>expect(create).toHaveBeenCalledOnce());
 expect(append).not.toHaveBeenCalled();
 expect(create).toHaveBeenCalledWith({type:'product',name:'New item',code:'00123',unit:'piece',unitId:'',salePrice:'30'});
});
it('rejects stale batch and aborts late OCR on unmount',async()=>{
 let resolve!:(value:{text:string;confidence:number})=>void;
 read.mockImplementation(()=>new Promise(r=>{resolve=r;}));
 const append=vi.fn();
 const view=render(<PurchaseInvoiceImageDraft lang="ar" catalog={catalog} onAppendMany={append}/>);
 fireEvent.click(screen.getByRole('button',{name:'قراءة فاتورة من صورة'}));
 fireEvent.change(screen.getByLabelText('صورة الفاتورة'),{target:{files:[photo]}});
 fireEvent.click(screen.getByRole('button',{name:'اقرأ الصورة'}));
 await waitFor(()=>expect(read).toHaveBeenCalled());
 const signal=read.mock.calls[0][1] as AbortSignal;
 view.unmount();expect(signal.aborted).toBe(true);
 await act(async()=>resolve({text:'سكر 2 25',confidence:92}));
 expect(append).not.toHaveBeenCalled();
});
