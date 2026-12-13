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
