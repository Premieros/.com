const stillCandidates = new Set(['image/jpeg', 'image/png', 'image/webp']);

function ascii(view: DataView, start: number, length: number): string {
  return Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(start + i))).join('');
}

/** Do not rasterize animated sources into a single frame. */
export async function isAnimatedPhoto(file: Pick<File, 'type' | 'slice' | 'arrayBuffer'>): Promise<boolean> {
  if (file.type === 'image/webp') {
    const view = new DataView(await file.slice(0, 21).arrayBuffer());
    return view.byteLength >= 21 && ascii(view, 0, 4) === 'RIFF' && ascii(view, 8, 4) === 'WEBP'
      && ascii(view, 12, 4) === 'VP8X' && (view.getUint8(20) & 2) !== 0;
  }
  if (file.type !== 'image/png') return false;
  const view = new DataView(await file.arrayBuffer());
  if (view.byteLength < 8 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return false;
  for (let offset = 8; offset + 12 <= view.byteLength;) {
    const size = view.getUint32(offset);
    const type = ascii(view, offset + 4, 4);
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    offset += 12 + size;
  }
  return false;
}

/** Resize and compress still photos; retain the source when conversion adds bytes or is unsupported. */
export async function optimizePhoto(file: File, maxEdge: number): Promise<File> {
  if (!file.size || !stillCandidates.has(file.type) || !Number.isFinite(maxEdge) || maxEdge < 1
    || typeof createImageBitmap !== 'function') return file;

  let bitmap: ImageBitmap | undefined;
  try {
    if (await isAnimatedPhoto(file)) return file;
    bitmap = await createImageBitmap(file);
    if (!bitmap.width || !bitmap.height) return file;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    if (file.type === 'image/webp' && scale === 1 && file.size < 160_000) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.72]) {
      const photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (photo?.type !== 'image/webp') return file;
      if (photo.size > 0 && photo.size < file.size) {
        return new File([photo], file.name.replace(/\.[^.]+$/, '') + '.webp', { type: photo.type });
      }
    }
    return file;
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}
