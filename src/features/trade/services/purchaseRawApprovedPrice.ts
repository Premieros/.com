import { supabase } from '@/api';

/**
 * Read one effective event through Premier's existing branch/permission RLS.
 * These events, not mutable catalog default cost or batch average, are the
 * source of approved costs used by Premier's current-cost cache.
 */
export async function loadPurchaseRawApprovedPrice(branchId: string, rawMaterialId: string): Promise<number | null> {
  const { data, error } = await supabase.from('raw_material_price_events')
    .select('unit_cost')
    .eq('branch_id', branchId)
    .eq('raw_material_id', rawMaterialId)
    .lte('priced_at', new Date().toISOString())
    .order('priced_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const value = data.unit_cost == null ? NaN : Number(data.unit_cost);
  if (!Number.isFinite(value) || value < 0) throw new Error('INVALID_APPROVED_PRICE');
  return value;
}

/** One bounded active-read pool for an invoice screen, with no retained price cache. */
export function createPurchasePriceLookup(
  load = loadPurchaseRawApprovedPrice,
  concurrency = 4,
) {
  let active = 0;
  const waiting: Array<() => void> = [];
  const inFlight = new Map<string, Promise<number | null>>();
  const runNext = () => {
    while (active < concurrency && waiting.length) waiting.shift()?.();
  };
  return (accountId: string, branchId: string, rawMaterialId: string): Promise<number | null> => {
    const key = JSON.stringify([accountId, branchId, rawMaterialId]);
    const existing = inFlight.get(key);
    if (existing) return existing;
    const request = new Promise<number | null>((resolve, reject) => {
      waiting.push(() => {
        active++;
        Promise.resolve().then(() => load(branchId, rawMaterialId)).then(resolve, reject).finally(() => {
          inFlight.delete(key);
          active--;
          runNext();
        });
      });
    });
    inFlight.set(key, request);
    runNext();
    return request;
  };
}
