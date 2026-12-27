// @vitest-environment node
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { expect, it } from 'vitest';

it('recognizes actual Arabic and English text and numbers using installed local language assets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'premier-invoice-ocr-'));
  try {
    for (const lang of ['ara','eng']) {
      await copyFile(resolve('node_modules/@tesseract.js-data',lang,'4.0.0_best_int',lang+'.traineddata.gz'), join(dir,lang+'.traineddata.gz'));
    }
    const worker = await createWorker(['ara','eng'], OEM.LSTM_ONLY, {langPath:dir,cacheMethod:'none'});
    try {
      await worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK});
      const {data} = await worker.recognize(resolve('tests/fixtures/purchase-ocr-synthetic.png'));
      expect(data.text).toContain('SKU 12345 2 19.50');
      expect(data.text).toMatch(/سكر\s+2\s+25\.00/);
      expect(data.text).toContain('فاتورة مشتريات');
    } finally { await worker.terminate(); }
  } finally { await rm(dir,{recursive:true,force:true}); }
},30_000);
