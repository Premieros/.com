import * as XLSX from 'xlsx';
import { buildExcelWorkbook, type ExcelExportOptions } from '@/lib/excel';

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<ExcelExportOptions>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

worker.onmessage = ({ data }) => {
  try {
    const bytes = XLSX.write(buildExcelWorkbook(data, XLSX), {
      type: 'array', bookType: 'xlsx', compression: true, cellStyles: true,
    }) as ArrayBuffer;
    worker.postMessage({ bytes }, [bytes]);
  } catch {
    worker.postMessage({ failed: true });
  }
};
