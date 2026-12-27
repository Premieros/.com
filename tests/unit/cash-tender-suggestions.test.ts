import { describe, expect, it } from 'vitest';
import { nearestCashTenderAmounts } from '@/features/pos/utils/cashTenderSuggestions';

describe('cash tender amount suggestions', () => {
  it('selects nearest cash values without rounding the actual invoice', () => {
    expect(nearestCashTenderAmounts(153)).toEqual([155, 160, 200]);
    expect(nearestCashTenderAmounts(153.25)).toEqual([155, 160, 200]);
    expect(nearestCashTenderAmounts(4.99)).toEqual([5,10,50]);
  });
  it('never duplicates exact or equivalent values and uses cent precision', () => {
    expect(nearestCashTenderAmounts(150.00000000001)).toEqual([155,160,200]);
    expect(nearestCashTenderAmounts(155)).toEqual([160,200]);
    expect(nearestCashTenderAmounts(199.99)).toEqual([200]);
    expect(nearestCashTenderAmounts(0.1 + 0.2)).toEqual([5,10,50]);
  });
  it('does not offer invalid or overflow amounts', () => {
    for (const invalid of [0, -5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) expect(nearestCashTenderAmounts(invalid)).toEqual([]);
  });
});
