import { describe, expect, it, vi } from 'vitest';
vi.mock('@/api', () => ({ supabase: {} }));
import { createPurchasePriceLookup } from '@/features/trade/services/purchaseRawApprovedPrice';

describe('Premier approved-price lookup pool', () => {
  it('caps concurrent selections; deduplicates only in-flight same-user, same-branch entries', async () => {
    const pending: Array<(value: number) => void> = [];
    const load = vi.fn(() => new Promise<number>((resolve) => pending.push(resolve)));
    const lookup = createPurchasePriceLookup(load, 2);
    const a = lookup('user-a', 'branch-a', 'same');
    expect(lookup('user-a', 'branch-a', 'same')).toBe(a);
    const b = lookup('user-a', 'branch-b', 'same');
    const c = lookup('user-b', 'branch-a', 'same');
    await Promise.resolve();
    expect(load.mock.calls).toEqual([['branch-a', 'same'], ['branch-b', 'same']]);
    pending[0](0);
    await expect(a).resolves.toBe(0);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(load).toHaveBeenLastCalledWith('branch-a', 'same');
    pending[1](5);
    pending[2](12);
    await expect(b).resolves.toBe(5);
    await expect(c).resolves.toBe(12);
    const refreshed = lookup('user-a', 'branch-a', 'same');
    expect(refreshed).not.toBe(a);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(4));
    pending[3](22);
    await expect(refreshed).resolves.toBe(22);
  });
});
