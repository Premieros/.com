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

// The buffer lasts only for a single continuous keyboard-wedge read. Do not
// treat general text entry or a normal Tab as a scan without a catalog match.
export function createPosBarcodeBurst() {
  let value = '';
  let last = -Infinity;
  return {
    reset() { value = ''; last = -Infinity; },
    read(key: string, time: number): string | null {
      if (time - last > 55) value = '';
      if (key === 'Shift') return null; // some scanners emit Shift for uppercase
      last = time;
      if (key === 'Enter' || key === 'Tab') {
        const result = value;
        value = '';
        return result.length >= 6 && result.length <= 64 ? normalizePosBarcode(result) : null;
      }
      if (!BARCODE_KEY.test(key)) value = '';
      else if (value.length <= 64) value += key;
      return null;
    },
  };
}
