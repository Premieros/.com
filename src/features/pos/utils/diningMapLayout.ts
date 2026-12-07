import type { DiningTable, DiningTableLayout } from '@/lib/types';

export function normalizeTableLayout(layout?: Partial<DiningTableLayout> | null): DiningTableLayout {
  const bounded = (value: number | undefined, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  return {
    x: bounded(layout?.x, 0, 0, 5000),
    y: bounded(layout?.y, 0, 0, 5000),
    w: bounded(layout?.w, 120, 70, 800),
    h: bounded(layout?.h, 80, 46, 800),
  };
}

export function diningMapPositions(tables: DiningTable[]) {
  const positions = tables.map(table => ({ table, layout: normalizeTableLayout(table.layout) }));
  const reserved = new Set(positions.map(({ layout }) => `${layout.x},${layout.y}`));
  const used = new Set<string>();
  return positions.map(({ table, layout: original }) => {
    let layout = original;
    const key = () => `${layout.x},${layout.y}`;
    // Legacy tables can share one origin. Give those tables reachable positions.
    if (used.has(key())) {
      let index = 0;
      do {
        layout = { ...layout, x: index % 6 * 148, y: Math.floor(index / 6) * 108 };
        index += 1;
      } while (used.has(key()) || reserved.has(key()));
    }
    used.add(key());
    return { table, layout };
  });
}
