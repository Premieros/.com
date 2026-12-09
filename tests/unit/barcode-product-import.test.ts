import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { readBarcodeProducts, saveBarcodeProducts } from '@/features/catalog/barcodeProductImport';

const mocks = vi.hoisted(() => ({ from: vi.fn(), createProduct: vi.fn(), createBatch: vi.fn() }));
vi.mock('@/api', () => ({
  supabase: { from: mocks.from },
  catalog: { createProduct: mocks.createProduct, createBarcodeProductBatch: mocks.createBatch },
}));

function workbook(rows: (string | number)[][], formats: Record<string, string> = {}) {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  for (const [cell, format] of Object.entries(formats)) sheet[cell].z = format;
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Products');
  return { arrayBuffer: async () => XLSX.write(book, { type: 'array', bookType: 'xlsx' }) } as File;
}

describe('barcode product import', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.createBatch.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
  });

  it('reads 5,000 items, keeps zeros, and reports invalid or repeated rows by worksheet line', async () => {
    const items = Array.from({ length: 4998 }, (_, index) => [
      `Item ${index}`, `001${String(index).padStart(10, '0')}`, 18,
    ]);
    const parsed = await readBarcodeProducts(workbook([
      ['اسم الصنف', 'الباركود', 'سعر البيع', 'التكلفة'],
      ['بسكويت', '٠٠١٢٣٤٥٦٧٨٩٠١', '١٢٫٥', 8],
      ['مياه', 12345, 7],
      ...items,
      ['مكرر', '0012345678901', 18],
      ['غير دقيق', 1234567890123456, 18],
      ['بلا سعر', '00012347', ''],
      ['تكلفة تالفة', '00012348', 1, -1],
    ], { B3: '0000000000000' }));
    expect(parsed.rows).toHaveLength(5000);
    expect(parsed.rows.slice(0, 2)).toEqual([
      { row: 2, name: 'بسكويت', barcode: '0012345678901', price: 12.5, cost: 8 },
      { row: 3, name: 'مياه', barcode: '0000000012345', price: 7, cost: 0 },
    ]);
    expect(parsed.issues.map(({ row, reason }) => [row, reason])).toEqual([
      [5002, 'duplicate'], [5003, 'barcode'], [5004, 'price'], [5005, 'cost'],
    ]);
  });

  it('preserves the original digits in CSV', async () => {
    const file = {
      arrayBuffer: async () => new TextEncoder().encode('name,barcode,price\nWater,000012378901000001,9').buffer,
    } as File;
    const { rows } = await readBarcodeProducts(file);
    expect(rows[0]?.barcode).toBe('000012378901000001');
  });

  it('sends 5,000 products in 25 bounded calls without loading the existing catalog', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      row: i + 2, barcode: String(i + 1).padStart(8, '0'), name: `Item ${i}`, price: 10, cost: 5,
    }));
    mocks.createBatch.mockImplementation(async ({ p_rows }) => ({
      data: p_rows.map(() => 'added'), error: null,
    }));
    const onProgress = vi.fn();
    expect(await saveBarcodeProducts('branch-1', 'market', rows, onProgress)).toEqual({ added: 5000, issues: [] });
    expect(mocks.createBatch).toHaveBeenCalledTimes(25);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(onProgress).toHaveBeenLastCalledWith(5000);
  });

  it('stops after an unconfirmed batch and preserves confirmed counts for retry', async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      row: i + 2, barcode: String(i + 1), name: `Item ${i}`, price: 10, cost: 5,
    }));
    mocks.createBatch.mockResolvedValueOnce({ data: Array(200).fill('added'), error: null })
      .mockRejectedValueOnce(new Error('connection interrupted'));
    expect(await saveBarcodeProducts('branch-1', 'market', rows, vi.fn())).toEqual({
      added: 200, issues: [{ row: 202, barcode: '201', reason: 'save' }],
    });
    expect(mocks.createProduct).not.toHaveBeenCalled();
  });

  it('skips existing codes across catalog pages and safely retries a failed row', async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => ({
      id: String(index).padStart(4, '0'), barcode: `011${index}`, sku: null,
    }));
    const secondPage: { id: string; barcode: string | null; sku: string | null }[] = [{ id: '0500', barcode: null, sku: '000111' }];
    const gt = vi.fn().mockResolvedValue({ data: secondPage, error: null });
    const limit = vi.fn().mockReturnValue(Object.assign(Promise.resolve({ data: firstPage, error: null }), { gt }));
    const eq = vi.fn().mockReturnValue({ order: () => ({ limit }) });
    mocks.from.mockReturnValue({ select: () => ({ eq }) });
    mocks.createProduct.mockResolvedValueOnce({ data: { success: true, product_id: 'new' }, error: null })
      .mockResolvedValueOnce({ data: null, error: 'timeout' });
    const { rows } = await readBarcodeProducts(workbook([
      ['Name', 'Barcode', 'Sale Price'],
      ['Existing', '000111', 9],
      ['Water', '000112', 10],
      ['Coffee', '000113', 11],
    ]));
    const onProgress = vi.fn();
    expect(await saveBarcodeProducts('branch-1', 'market', rows, onProgress)).toEqual({
      added: 1,
      issues: [
        { row: 2, barcode: '000111', reason: 'existing' },
        { row: 4, barcode: '000113', reason: 'save' },
      ],
    });
    expect(eq).toHaveBeenCalledWith('branch_id', 'branch-1');
    expect(gt).toHaveBeenCalledWith('id', '0499');
    expect(mocks.createProduct).toHaveBeenCalledWith(expect.objectContaining({
      p_branch_id: 'branch-1', p_category_id: 'market', p_barcode: '000112', p_sale_price: 10,
    }));
    expect(onProgress).toHaveBeenLastCalledWith(3);

    secondPage.push({ id: '0501', barcode: '000112', sku: null });
    mocks.createProduct.mockClear().mockResolvedValue({ data: { success: true, product_id: 'retried' }, error: null });
    expect((await saveBarcodeProducts('branch-1', 'market', rows, onProgress)).added).toBe(1);
    expect(mocks.createProduct).toHaveBeenCalledTimes(1);
    expect(mocks.createProduct).toHaveBeenLastCalledWith(expect.objectContaining({ p_barcode: '000113' }));
  });
});
