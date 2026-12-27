/** Cash tender shortcuts are input suggestions only. They never round the
 * invoice, post a payment, change discounts, or select a payment method. */
export function nearestCashTenderAmounts(total: number): number[] {
  const cents = Math.round(total * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return [];
  const suggested = new Set<number>();
  for (const step of [500, 1000, 5000]) {
    const rounded = (Math.floor(cents / step) + 1) * step;
    if (Number.isSafeInteger(rounded) && rounded > cents) suggested.add(rounded);
  }
  return [...suggested].sort((a, b) => a - b).map(value => value / 100);
}
