import { catalog, supabase } from '@/api';

export type BarcodeImportRow = {
  row: number;
  name: string;
  barcode: string;
  price: number;
  cost: number;
};

export type BarcodeImportIssue = {
  row: number;
  barcode: string;
  reason: 'name' | 'barcode' | 'price' | 'cost' | 'duplicate' | 'existing' | 'save';
};

const headers = {
  name: ['name', 'productname', 'اسم الصنف', 'اسم المنتج', 'الاسم'],
  barcode: ['barcode', 'ean', 'gtin', 'الباركود', 'باركود'],
  price: ['price', 'saleprice', 'sellingprice', 'سعر البيع', 'السعر'],
  cost: ['cost', 'costprice', 'purchaseprice', 'التكلفة', 'سعر التكلفة'],
};

const headerKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');
const digits = (value: string) => value.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16));

function amount(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : NaN;
  const valueText = digits(String(value ?? '').trim()).replace('٫', '.');
  return /^\d+(?:\.\d+)?$/.test(valueText) ? Number(valueText) : NaN;
}

export async function downloadBarcodeProductTemplate(columns: [string, string, string, string]) {
  const XLSX = await import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([columns]);
  sheet['!cols'] = [{ wch: 32 }, { wch: 24 }, { wch: 16 }, { wch: 16 }];
  for (let row = 2; row <= 10001; row++) {
    sheet[`B${row}`] = { t: 's', v: '', z: '@' };
  }
  sheet['!ref'] = 'A1:D10001';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Products');
  XLSX.writeFile(book, 'market-barcode-import.xlsx', { compression: true });
}

export async function readBarcodeProducts(file: File) {
  const XLSX = await import('xlsx');
  const book = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array', raw: true, cellDates: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.['!ref']) throw new Error('EMPTY_FILE');

  const range = XLSX.utils.decode_range(sheet['!ref']);
  const header = (col: number) => sheet[XLSX.utils.encode_cell({ r: range.s.r, c: col })]?.v;
  const findColumn = (aliases: string[]) => {
    const keys = aliases.map(headerKey);
    for (let col = range.s.c; col <= range.e.c; col++) {
      if (keys.includes(headerKey(String(header(col) ?? '')))) return col;
    }
    return -1;
  };
  const nameCol = findColumn(headers.name);
  const barcodeCol = findColumn(headers.barcode);
  const priceCol = findColumn(headers.price);
  const costCol = findColumn(headers.cost);
  if ([nameCol, barcodeCol, priceCol].includes(-1)) throw new Error('REQUIRED_COLUMNS');

  const rows: BarcodeImportRow[] = [];
  const issues: BarcodeImportIssue[] = [];
  const seen = new Set<string>();
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const read = (c: number) => c < 0 ? undefined : sheet[XLSX.utils.encode_cell({ r, c })];
    const name = String(read(nameCol)?.v ?? '').trim();
    const code = read(barcodeCol);
    const priceValue = read(priceCol)?.v;
    const costValue = read(costCol)?.v;
    if (!name && !String(code?.v ?? '').trim() && priceValue == null && costValue == null) continue;

    let barcode = digits(String(code?.v ?? '').trim());
    if (code?.t === 'n' && typeof code.v === 'number') {
      const formatted = XLSX.utils.format_cell(code);
      barcode = Number.isSafeInteger(code.v) && code.v > 0 && code.v < 1e15
        ? (/^\d+$/.test(formatted) ? formatted : String(code.v))
        : '';
    }
    const price = amount(priceValue);
    const cost = costValue == null || String(costValue).trim() === '' ? 0 : amount(costValue);
    const reason = !name ? 'name' : !/^\d{1,40}$/.test(barcode) ? 'barcode'
      : !Number.isFinite(price) ? 'price' : !Number.isFinite(cost) ? 'cost'
      : seen.has(barcode) ? 'duplicate' : null;
    if (reason) issues.push({ row: r + 1, barcode, reason });
    else {
      seen.add(barcode);
      rows.push({ row: r + 1, barcode, name, price, cost });
    }
  }
  return { rows, issues };
}

async function saveBarcodeProductsLegacy(
  branchId: string,
  categoryId: string,
  rows: BarcodeImportRow[],
  onProgress: (processed: number) => void,
) {
  const existing = new Set<string>();
  const pageSize = 500;
  let after: string | undefined;
  for (;;) {
    let query = supabase.from('products').select('id,barcode,sku').eq('branch_id', branchId).order('id').limit(pageSize);
    if (after) query = query.gt('id', after);
    const { data, error } = await query;
    if (error || !data) throw new Error('CATALOG_READ_FAILED');
    for (const product of data) {
      if (product.barcode) existing.add(product.barcode);
      if (product.sku) existing.add(product.sku);
    }
    if (data.length < pageSize) break;
    after = data[data.length - 1].id;
  }

  let added = 0;
  const issues: BarcodeImportIssue[] = [];
  const parallel = 6;
  for (let start = 0; start < rows.length; start += parallel) {
    const batch = rows.slice(start, start + parallel);
    const results = await Promise.all(batch.map(async (item): Promise<BarcodeImportIssue | null> => {
      const issue = { row: item.row, barcode: item.barcode };
      if (existing.has(item.barcode)) return { ...issue, reason: 'existing' };
      try {
        const { data, error } = await catalog.createProduct({
          p_branch_id: branchId,
          p_category_id: categoryId,
          p_name: item.name,
          p_barcode: item.barcode,
          p_sale_price: item.price,
          p_cost_price: item.cost,
          p_wholesale_price: item.price,
          p_units: [{ unit_name: 'قطعة', unit_name_en: 'piece', is_base: true, sale_price: item.price, cost_price: item.cost }],
        });
        if (!error && data?.success && data.product_id) return null;
      } catch {
        // Retrying the workbook checks the branch again before creating anything.
      }
      return { ...issue, reason: 'save' };
    }));
    for (const issue of results) {
      if (issue) issues.push(issue);
      else added++;
    }
    onProgress(start + batch.length);
  }
  return { added, issues };
}


export async function saveBarcodeProducts(
  branchId: string,
  categoryId: string,
  rows: BarcodeImportRow[],
  onProgress: (processed: number) => void,
) {
  const batchSize = 200;
  let added = 0;
  const issues: BarcodeImportIssue[] = [];
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    const result = await catalog.createBarcodeProductBatch({
      p_branch_id: branchId,
      p_category_id: categoryId,
      p_rows: batch.map(({ name, barcode, price, cost }) => ({ name, barcode, price, cost })),
    }).catch(() => null);
    if (start === 0 && result?.error?.code === 'PGRST202') {
      return saveBarcodeProductsLegacy(branchId, categoryId, rows, onProgress);
    }
    const statuses = result?.data;
    if (result?.error || !Array.isArray(statuses) || statuses.length !== batch.length
      || statuses.some(status => status !== 'added' && status !== 'existing' && status !== 'save')) {
      for (const item of rows.slice(start)) issues.push({ row: item.row, barcode: item.barcode, reason: 'save' });
      break;
    }
    statuses.forEach((status, index) => {
      if (status === 'added') added++;
      else issues.push({ row: batch[index].row, barcode: batch[index].barcode, reason: status });
    });
    onProgress(start + batch.length);
  }
  return { added, issues };
}
