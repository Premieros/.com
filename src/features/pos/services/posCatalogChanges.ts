import type { Category, Product } from '@/lib/types';

export type PosCatalogChange =
  | { entity: 'products'; id: string; record: Product | null }
  | { entity: 'categories'; id: string; record: Category | null };

export type PosCatalogChanges = {
  revision: string;
  full_snapshot: boolean;
  changes: PosCatalogChange[];
};

export type PosCatalogSnapshot = { revision: string; products: Product[]; categories: Category[] };

let recent: { userId: string; branchId: string; data: PosCatalogSnapshot } | null = null;

export function getPosCatalogSnapshot(userId: string, branchId: string) {
  return recent?.userId === userId && recent.branchId === branchId ? recent.data : null;
}

export function savePosCatalogSnapshot(userId: string, branchId: string, data: PosCatalogSnapshot) {
  recent = { userId, branchId, data };
}

export function clearPosCatalogSnapshot(userId: string, branchId: string) {
  if (recent?.userId === userId && recent.branchId === branchId) recent = null;
}

export function applyPosCatalogChanges(snapshot: PosCatalogSnapshot, result: PosCatalogChanges): PosCatalogSnapshot {
  if (result.changes.length === 0) return { ...snapshot, revision: result.revision };
  const products = new Map(snapshot.products.map(row => [row.id, row]));
  const categories = new Map(snapshot.categories.map(row => [row.id, row]));
  for (const change of result.changes) {
    if (change.entity === 'products') {
      if (change.record) products.set(change.id, change.record);
      else products.delete(change.id);
    } else {
      if (change.record) categories.set(change.id, change.record);
      else categories.delete(change.id);
    }
  }
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  return { revision: result.revision, products: [...products.values()].sort(byName), categories: [...categories.values()].sort(byName) };
}
