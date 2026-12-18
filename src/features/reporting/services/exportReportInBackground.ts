import type { ExcelExportOptions } from '@/lib/excel';

export async function exportReportInBackground(options: ExcelExportOptions, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
  if (typeof Worker !== 'function') throw new Error('EXCEL_EXPORT_WORKER_UNAVAILABLE');
  const worker = new Worker(new URL('./reportExcel.worker.ts', import.meta.url), { type: 'module' });
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const cleanup = () => {
      worker.terminate();
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const cancel = () => fail(new DOMException('Export cancelled', 'AbortError'));
    const timeout = setTimeout(() => fail(new Error('EXCEL_EXPORT_TIMEOUT')), 90_000);
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }) => {
      if (!(data?.bytes instanceof ArrayBuffer) || !data.bytes.byteLength) {
        fail(new Error('EXCEL_EXPORT_FAILED'));
        return;
      }
      cleanup();
      resolve(data.bytes);
    };
    worker.onerror = () => fail(new Error('EXCEL_EXPORT_FAILED'));
    worker.onmessageerror = () => fail(new Error('EXCEL_EXPORT_FAILED'));
    try { worker.postMessage(options); }
    catch { fail(new Error('EXCEL_EXPORT_BAD_PAYLOAD')); }
  });
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${options.filename}.xlsx`;
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
