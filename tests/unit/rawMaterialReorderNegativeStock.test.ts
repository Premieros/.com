import { describe, expect, it } from 'vitest';
import { buildRawReorderLines, suggestRawReorderQty, invalidReorderQuantity, reorderLinesToProcurementItems } from '@/lib/reorder';

describe('raw material reorder quantity', () => {
  it('covers the full negative balance when the minimum is unset', () => {
    expect(suggestRawReorderQty({ quantity: -4732, min_stock: 0 })).toBe(4732);
  });

  it('replenishes a deficit through the specified minimum', () => {
    expect(suggestRawReorderQty({ quantity: -8, min_stock: 12 })).toBe(20);
  });

  it('preserves the single-unit fallback at zero with no minimum', () => {
    expect(suggestRawReorderQty({ quantity: 0, min_stock: 0 })).toBe(1);
  });

  it('does not suggest ordering healthy stock with no minimum', () => {
    expect(suggestRawReorderQty({ quantity: 5, min_stock: 0 })).toBe(0);
  });

  it('uses the full deficit in a purchase-request suggestion', () => {
    const lines = buildRawReorderLines([{
      raw_material_id: 'raw-1',
      name: 'Sugar packs',
      unit_name: 'pack',
      quantity: -4732,
      min_stock: 0,
      default_cost: 1,
    }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ on_hand: -4732, suggested_qty: 4732 });
  });
});

describe('purchase request reorder quantity preflight', () => {
  const lines = buildRawReorderLines([
    { raw_material_id: 'raw-1', name: 'Flour', unit_name: 'kg', quantity: -2, min_stock: 0, default_cost: 1 },
    { raw_material_id: 'raw-2', name: 'Sugar', unit_name: 'kg', quantity: -3, min_stock: 0, default_cost: 1 },
  ]);
  it.each([Infinity, -Infinity, NaN, -1])('identifies invalid override %s before request conversion', (quantity) => {
    expect(invalidReorderQuantity(lines, { 'raw:raw-1': quantity })?.key).toBe('raw:raw-1');
    expect(reorderLinesToProcurementItems(lines, { 'raw:raw-1': quantity }).map((x) => x.raw_material_id)).toEqual(['raw-2']);
  });
  it('allows valid fractional quantities and deliberate zero omission', () => {
    expect(invalidReorderQuantity(lines, { 'raw:raw-1': 1.25, 'raw:raw-2': 0 })).toBeUndefined();
    expect(reorderLinesToProcurementItems(lines, { 'raw:raw-1': 1.25, 'raw:raw-2': 0 })).toEqual([
      { raw_material_id: 'raw-1', quantity: 1.25, unit_name: 'kg', estimated_cost: 1 },
    ]);
  });
  it('identifies non-finite suggested values as well as overrides', () => {
    expect(invalidReorderQuantity([{ ...lines[0], suggested_qty: Infinity }], {})?.key).toBe(lines[0].key);
    expect(reorderLinesToProcurementItems([{ ...lines[0], suggested_qty: Infinity }], {})).toEqual([]);
  });
});
