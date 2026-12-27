import { copyFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

// Assets are self-hosted and fetched on demand, outside route pre-cache.
export async function preparePurchaseOcr(root = process.cwd()) {
  const target = resolve(root, 'public/ocr/v7');
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  const assets = [
    ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
    ['node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt', 'worker.LICENSE.txt'],
    ['node_modules/tesseract.js/LICENSE.md', 'tesseract.LICENSE.txt'],
    ['node_modules/tesseract.js-core/LICENSE', 'core.LICENSE.txt'],
    ['node_modules/@tesseract.js-data/ara/4.0.0_best_int/ara.traineddata.gz', 'ara.traineddata.gz'],
    ['node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
    ...['lstm', 'simd-lstm', 'relaxedsimd-lstm'].flatMap(kind =>
      ['wasm.js', 'wasm'].map(ext => ['node_modules/tesseract.js-core/tesseract-core-' + kind + '.' + ext, 'tesseract-core-' + kind + '.' + ext]))
  ];
  for (const [source, name] of assets) {
    const path = resolve(root, source);
    const { size } = await stat(path);
    if (!size || size > 15 * 1024 * 1024) throw new Error('OCR_ASSET_SIZE_INVALID:' + name);
    await copyFile(path, join(target, name));
  }
  await writeFile(join(target, 'NOTICE.txt'), 'Tesseract.js 7.0.0 / Tesseract.js-core 7.0.0, Apache-2.0. Language data from @tesseract.js-data/ara and eng 1.0.0, integerized LSTM language data from https://github.com/naptha/tessdata (Apache-2.0; see core.LICENSE.txt). See upstream https://github.com/tesseract-ocr/tessdata_best and https://github.com/naptha/tesseract.js.\n');
}
await preparePurchaseOcr();
