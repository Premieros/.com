import { afterEach, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { buildExcelWorkbook } from '@/lib/excel';
import { exportReportInBackground } from '@/features/reporting/services/exportReportInBackground';

const options = { filename: 'test', title: 'تقرير', lang: 'ar' as const, data: [{ total: 15 }, { total: -3 }], totalRow: { total: 12 } };
afterEach(() => vi.unstubAllGlobals());

it('preserves numeric data and total after Excel serialization', () => {
  const book = buildExcelWorkbook(options, XLSX);
  const read = XLSX.read(XLSX.write(book, { type: 'array', bookType: 'xlsx' }), { type: 'array' });
  expect(read.SheetNames).toEqual(['ملخص', 'Sheet1']);
  expect(XLSX.utils.sheet_to_json(read.Sheets.Sheet1)).toEqual([{ total: 15 }, { total: -3 }, { total: 12 }]);
});

it('terminates an active worker without a download when scope changes', async () => {
  const terminate = vi.fn();
  const postMessage = vi.fn();
  vi.stubGlobal('Worker', class { terminate = terminate; postMessage = postMessage; });
  const controller = new AbortController();
  const pending = expect(exportReportInBackground(options, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await pending;
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(options);
  expect(terminate).toHaveBeenCalledOnce();
});
