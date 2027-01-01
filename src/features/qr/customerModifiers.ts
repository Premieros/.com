import type { QrItem, QrModifierGroup, QrModifierSnapshot, QrProduct } from './service';

// Catalog prices are quotes only. The QR server must reresolve selection and price on intake/approval.
// Absence is the existing option-less API; malformed or unfulfillable groups are never treated as optional.
export function customerModifierGroups(product: QrProduct): QrModifierGroup[] | null {
  if (product.modifier_groups === undefined) return [];
  if (!Array.isArray(product.modifier_groups)) return null;
  const seenGroups = new Set<string>(), seenOptions = new Set<string>();
  for (const group of product.modifier_groups) {
    if (!group || typeof group.id !== 'string' || !group.id || seenGroups.has(group.id) ||
        typeof group.name !== 'string' || !Number.isInteger(group.min_selections) || group.min_selections < 0 ||
        !Number.isInteger(group.max_selections) || group.max_selections < 1 || group.min_selections > group.max_selections ||
        !Array.isArray(group.options) || group.options.length < group.min_selections) return null;
    seenGroups.add(group.id);
    for (const option of group.options) {
      if (!option || typeof option.id !== 'string' || !option.id || seenOptions.has(option.id) ||
          typeof option.name !== 'string' || typeof option.price_delta !== 'number' || !Number.isFinite(option.price_delta)) return null;
      seenOptions.add(option.id);
    }
  }
  return product.modifier_groups;
}

export function customerModifierKey(productId: string, selected: readonly string[] = []): string {
  return Array.isArray(selected) && selected.length && selected.every(id => typeof id === 'string') ? productId + ':' + [...selected].sort().join(',') : productId;
}
export function customerItemKey(item: Pick<QrItem, 'product_id' | 'modifier_option_ids'>) {
  return customerModifierKey(item.product_id, item.modifier_option_ids);
}

export function customerModifierQuote(product: QrProduct, optionIds: readonly string[]) {
  const groups = customerModifierGroups(product);
  const wellFormed = Array.isArray(optionIds) && optionIds.every(id => typeof id === 'string' && !!id);
  const ids = wellFormed ? [...optionIds].sort() : [];
  const snapshot: QrModifierSnapshot[] = [];
  const price = Number(product.price);
  if (!wellFormed || !groups || !Number.isFinite(price) || price < 0 || ids.length > 30 || new Set(ids).size !== ids.length) {
    return { valid: false, price: 0, ids, snapshot };
  }
  let delta = 0, countsValid = true;
  for (const group of groups) {
    const selected = group.options.filter(option => ids.includes(option.id));
    if (selected.length < group.min_selections || selected.length > group.max_selections) countsValid = false;
    for (const option of selected) {
      delta += Math.round(option.price_delta * 100);
      snapshot.push({ group_id: group.id, group_name: group.name, group_name_en: group.name_en,
        option_id: option.id, option_name: option.name, option_name_en: option.name_en, price_delta: option.price_delta });
    }
  }
  return { valid: countsValid && snapshot.length === ids.length, price: Math.max(0, Math.round(price * 100) + delta) / 100, ids, snapshot };
}

export function customerModifierText(item: { modifiers_snapshot?: Pick<QrModifierSnapshot, 'group_name' | 'group_name_en' | 'option_name' | 'option_name_en'>[] }, english: boolean) {
  if (!Array.isArray(item.modifiers_snapshot)) return '';
  return item.modifiers_snapshot.filter(option => option && typeof option.group_name === 'string' && typeof option.option_name === 'string').map(option => {
    const group = english ? option.group_name_en || option.group_name : option.group_name;
    const name = english ? option.option_name_en || option.option_name : option.option_name;
    return group + ': ' + name;
  }).join(' · ');
}
