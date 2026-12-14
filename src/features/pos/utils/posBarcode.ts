export function normalizePosBarcode(value: string): string {
  return value.trim().replace(/[٠-٩۰-۹]/g, digit =>
    String(digit.charCodeAt(0) - (digit <= '٩' ? 0x660 : 0x6f0)));
}

export function findPosBarcodeProduct<T extends { barcode: string | null; sku: string | null }>(
  products: T[],
  value: string,
): { kind: 'missing' } | { kind: 'ambiguous' } | { kind: 'found'; product: T; field: 'barcode' | 'sku' } {
  const code = normalizePosBarcode(value);
  if (!code) return { kind: 'missing' };
  for (const field of ['barcode', 'sku'] as const) {
    const matching = products.filter(product => normalizePosBarcode(product[field] ?? '') === code);
    if (matching.length > 1) return { kind: 'ambiguous' };
    if (matching[0]) return { kind: 'found', product: matching[0], field };
  }
  return { kind: 'missing' };
}

const BARCODE_KEY = /^[a-z0-9٠-٩۰-۹._/-]$/i;
export const POS_BARCODE_QUIET_MS = 100;
const SUFFIX_GRACE_MS = 180;

export function isUniqueCompletePosBarcode<T extends { barcode: string | null; sku: string | null }>(products: T[], code: string): boolean {
  const match = findPosBarcodeProduct(products, code);
  return match.kind === 'found' && match.field === 'barcode' && !products.some(product => {
    const other = normalizePosBarcode(product.barcode ?? '');
    return other.length > code.length && other.startsWith(code);
  });
}

// Wait for a suffix or a real quiet interval before accepting a complete read;
// never split a continuous sequence into guessed barcode prefixes.
export function createPosBarcodeBurst() {
  let value = '';
  let first = -Infinity;
  let last = -Infinity;
  let consumedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = () => { clearTimeout(timer); timer = undefined; };
  const clearBuffer = () => { value = ''; first = -Infinity; last = -Infinity; };
  const isSuffix = (key: string) => key === 'Enter' || key === 'Tab';
  const complete = () => value.length >= 6 && value.length <= 64 ? normalizePosBarcode(value) : null;
  return {
    reset() { clearTimer(); clearBuffer(); consumedAt = -Infinity; },
    consumeDelayedSuffix(key: string, time: number): boolean {
      if (isSuffix(key) && !value && time - consumedAt <= SUFFIX_GRACE_MS) {
        consumedAt = -Infinity;
        return true;
      }
      return false;
    },
    read(key: string, time: number, onIdle?: (code: string) => boolean): string | null {
      if (key === 'Shift') return null; // some scanners emit Shift for uppercase
      const maxSuffixDelay = timer === undefined ? 55 : POS_BARCODE_QUIET_MS;
      clearTimer();
      consumedAt = -Infinity;
      if (isSuffix(key)) {
        const result = time - last <= maxSuffixDelay ? complete() : null;
        clearBuffer();
        return result;
      }
      if (time - last > 55) clearBuffer();
      if (!BARCODE_KEY.test(key)) {
        clearBuffer();
        return null;
      }
      if (!value) first = time;
      if (value.length <= 64) value += key;
      last = time;
      const candidate = complete();
      // Requiring a rapid sequence, valid full catalog match, and a quiet
      // interval makes normal typing/navigation unavailable to the idle path.
      if (onIdle && candidate && (last - first) / (value.length - 1) <= 30) {
        timer = setTimeout(() => {
          clearBuffer();
          if (onIdle(candidate)) consumedAt = performance.now();
        }, POS_BARCODE_QUIET_MS);
      }
      return null;
    },
  };
}
