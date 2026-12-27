import type { Worker } from 'tesseract.js';

export type OcrResult = { text: string; confidence: number };

export function verifyInvoiceImage(file: File) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size === 0 || file.size > 8 * 1024 * 1024) {
    throw new Error('OCR_INVALID_IMAGE');
  }
}

/** Browser-only; the selected image stays on this device. All code and
 * trained data URLs are pinned to this application's own static assets. */
export async function readPurchaseInvoiceImage(file: File, signal: AbortSignal, onProgress: (value: number) => void): Promise<OcrResult> {
  verifyInvoiceImage(file);
  if (signal.aborted) throw new Error('OCR_CANCELLED');
  const { createWorker, OEM, PSM } = await import('tesseract.js');
  if (signal.aborted) throw new Error('OCR_CANCELLED');
  const root = new URL(import.meta.env.BASE_URL, window.location.href);
  const assetRoot = new URL('ocr/v7/', root);
  if (assetRoot.origin !== window.location.origin) throw new Error('OCR_UNSAFE_ORIGIN');
  let worker: Worker | undefined;
  let stopped = false;
  let rejectStop!: (error: Error) => void;
  const stop = new Promise<never>((_, reject) => { rejectStop = reject; });
  const cancel = () => { stopped = true; rejectStop(new Error('OCR_CANCELLED')); };
  signal.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => { stopped = true; rejectStop(new Error('OCR_TIMEOUT')); }, 90_000);
  try {
    const process = (async () => {
      // Decode and free the local object URL before recognition; bound
      // canvas dimensions and never upload the photo or OCR result.
      const url = URL.createObjectURL(file);
      const image = new Image();
      let canvas: HTMLCanvasElement;
      try {
        image.src = url;
        await image.decode();
        if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 16_000_000) {
          throw new Error('OCR_IMAGE_DIMENSIONS');
        }
        const factor = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('OCR_UNAVAILABLE');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      } finally {
        URL.revokeObjectURL(url);
      }
      if (stopped || signal.aborted) throw new Error('OCR_CANCELLED');
      const created = await createWorker(['ara','eng'], OEM.LSTM_ONLY, {
        workerPath: new URL('worker.min.js', assetRoot).href,
        corePath: assetRoot.href, langPath: assetRoot.href,
        workerBlobURL: false, legacyCore: false, legacyLang: false,
        logger: status => {
          if (!stopped && status.status === 'recognizing text') onProgress(Math.round(status.progress * 100));
        },
        errorHandler: () => { if (!stopped) { stopped = true; rejectStop(new Error('OCR_UNAVAILABLE')); } },
      });
      if (stopped || signal.aborted) {
        await created.terminate(); throw new Error('OCR_CANCELLED');
      }
      worker = created;
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      const { data } = await worker.recognize(canvas);
      canvas.width = 0; canvas.height = 0;
      if (!data.text.trim()) throw new Error('OCR_NO_TEXT');
      return { text: data.text, confidence: data.confidence };
    })();
    return await Promise.race([process, stop]);
  } finally {
    stopped = true;
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    await worker?.terminate().catch(() => {});
  }
}

export function normalizeInvoiceText(value: string) {
  return value.normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/\u066b/g, '.').replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').trim().toLocaleLowerCase();
}

export type ReviewLine = { source: string; name: string; quantity: string; price: string };
/** Narrow parser: suggestions only for exactly a trailing quantity and unit
 * price. Totals, extra numeric columns and unknown formats remain blank. */
export function reviewInvoiceText(text: string): ReviewLine[] {
  return text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 75).map(source => {
    const normalized = normalizeInvoiceText(source);
    const numbers = normalized.match(/(?:^|\s)(\d+(?:\.\d+)?)\b/g) || [];
    const match = normalized.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    const isSummary = /\b(?:total|subtotal|tax|vat|invoice|date|discount)\b|(?:اجمالي|المجموع|الضريبه|ضريبة|فاتورة|تاريخ|خصم)/i.test(normalized);
    if (!match || isSummary || numbers.length !== 2 || !/\p{L}/u.test(match[1])) {
      return { source, name: '', quantity: '', price: '' };
    }
    // These are suggestions, not confirmed transaction values.
    return { source, name: match[1], quantity: match[2], price: match[3] };
  });
}
