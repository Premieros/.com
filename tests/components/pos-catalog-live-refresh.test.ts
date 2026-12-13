import { afterEach, expect, it, vi } from 'vitest';
import { signalPosCatalogInvalidation } from '@/core/offline/posCatalogInvalidationSignal';
import { installPosCatalogRefresh, POS_CATALOG_PROBE_MS, resolvePosCatalogRefresh } from '@/features/pos/services/posCatalogRefresh';
import { findPosBarcodeProduct } from '@/features/pos/utils/posBarcode';
import type { Product } from '@/lib/types';

const previous = { revision: '5', products: [
  {id: 'same', name: 'Water', barcode: 'old1', branch_id: 'a'} as Product,
  {id: 'dies', name: 'Juice', barcode: 'delete2', branch_id: 'a'} as Product,
], categories: [] };
const updated = { ...previous.products[0], barcode: 'new3' };
const inserted = { ...previous.products[1], id: 'birth', barcode: 'create4' };

afterEach(() => vi.useRealTimers());

it('replaces the barcode, drops the deleted product, and scans the new product without loading a full catalog', async () => {
  const readDelta = vi.fn().mockResolvedValue({
    revision: '8', full_snapshot: false, changes: [
      { entity: 'products', id: updated.id, record: updated },
      { entity: 'products', id: 'dies', record: null },
      { entity: 'products', id: inserted.id, record: inserted },
    ],
  });
  const readFull = vi.fn().mockResolvedValue(null);
  const next = await resolvePosCatalogRefresh({ previous, readDelta, readFull, forceWhenUnavailable: false });
  expect(readDelta).toHaveBeenCalledExactlyOnceWith('5');
  expect(readFull).not.toHaveBeenCalled();
  expect(next?.revision).toBe('8');
  expect(findPosBarcodeProduct(next!.products, 'old1').kind).toBe('missing');
  expect(findPosBarcodeProduct(next!.products, 'delete2').kind).toBe('missing');
  expect(findPosBarcodeProduct(next!.products, 'new3')).toMatchObject({ product: updated });
  expect(findPosBarcodeProduct(next!.products, 'create4')).toMatchObject({ product: inserted });
  expect(previous.products[0].barcode).toBe('old1');
});

it('treats unchanged revisions as free of full reads; does not full-poll when the RPC is absent', async () => {
  const readFull = vi.fn().mockResolvedValue({ products: [], categories: [] });
  const readDelta = vi.fn().mockResolvedValueOnce({ revision: '5', full_snapshot: false, changes: [] }).mockResolvedValue(null);
  const args = { previous, readDelta, readFull, forceWhenUnavailable: false };
  expect(await resolvePosCatalogRefresh(args)).toBeNull();
  expect(await resolvePosCatalogRefresh(args)).toBeNull();
  expect(readFull).not.toHaveBeenCalled();
  expect(await resolvePosCatalogRefresh({ ...args, forceWhenUnavailable: true })).toEqual({ revision: null, products: [], categories: [] });
  expect(readFull).toHaveBeenCalledOnce();
});

it('does not install inconsistent pages when the branch changes during a required full snapshot', async () => {
  const readFull = vi.fn().mockResolvedValue({ products: [updated], categories: [] });
  const delta = { revision: '9', full_snapshot: true, changes: [] };
  const readDelta = vi.fn().mockResolvedValueOnce(delta).mockResolvedValueOnce({ ...delta, revision: '10' }).mockResolvedValue(delta);
  const args = { previous, readDelta, readFull, forceWhenUnavailable: false };
  expect(await resolvePosCatalogRefresh(args)).toBeNull();
  expect(await resolvePosCatalogRefresh(args)).toEqual({ revision: '9', products: [updated], categories: [] });
});

it('wakes only the correct branch and coalesces same-tab/sibling-tab notifications while busy', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const refresh = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(undefined);
  const dispose = installPosCatalogRefresh('a', refresh);
  signalPosCatalogInvalidation('b');
  expect(refresh).not.toHaveBeenCalled();
  signalPosCatalogInvalidation('a');
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
  window.dispatchEvent(new StorageEvent('storage', {key: 'premier:pos-catalog-invalidated:a', newValue: '1'}));
  signalPosCatalogInvalidation('a');
  expect(refresh).toHaveBeenCalledOnce();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh.mock.calls).toEqual([[true], [true]]);
  await vi.advanceTimersByTimeAsync(POS_CATALOG_PROBE_MS);
  expect(refresh).toHaveBeenLastCalledWith(false);
  dispose();
  await vi.advanceTimersByTimeAsync(POS_CATALOG_PROBE_MS);
  signalPosCatalogInvalidation('a');
  expect(refresh).toHaveBeenCalledTimes(3);
});
