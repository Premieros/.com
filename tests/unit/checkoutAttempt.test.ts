import { describe, expect, it } from 'vitest';
import {
  checkoutAttemptStorageKey,
  clearCheckoutAttempt,
  getOrCreateCheckoutAttempt,
  type CheckoutAttemptStorage,
} from '@/features/pos/services/checkoutAttempt';

function storage(): CheckoutAttemptStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

describe('durable POS checkout attempt marker', () => {
  it('reuses the operation key after a reload for the same owner, branch and request', () => {
    const durableStorage = storage();
    const key = checkoutAttemptStorageKey('cashier-1', 'branch-1');
    const first = getOrCreateCheckoutAttempt(durableStorage, key, 'same-request', () => 'operation-key-0001');
    const afterReload = getOrCreateCheckoutAttempt(durableStorage, key, 'same-request', () => 'must-not-be-used');
    expect(afterReload).toEqual(first);
  });

  it('fails closed when an ambiguous attempt exists for different cart contents', () => {
    const durableStorage = storage();
    const key = checkoutAttemptStorageKey('cashier-1', 'branch-1');
    getOrCreateCheckoutAttempt(durableStorage, key, 'first-request', () => 'operation-key-0001');
    expect(() => getOrCreateCheckoutAttempt(durableStorage, key, 'changed-request', () => 'operation-key-0002'))
      .toThrow('POS_PENDING_ATTEMPT_UNRESOLVED');
  });

  it('clears only the matching confirmed attempt and then allows the next sale', () => {
    const durableStorage = storage();
    const key = checkoutAttemptStorageKey('cashier-1', 'branch-1');
    clearCheckoutAttempt(durableStorage, key, 'same-request', 'wrong-operation-key');
    const first = getOrCreateCheckoutAttempt(durableStorage, key, 'same-request', () => 'operation-key-0001');
    clearCheckoutAttempt(durableStorage, key, first.fingerprint, first.operationKey);
    expect(getOrCreateCheckoutAttempt(durableStorage, key, 'next-request', () => 'operation-key-0002').operationKey)
      .toBe('operation-key-0002');
  });

  it('blocks corrupted attempt markers instead of silently creating a new key', () => {
    const durableStorage = storage();
    const key = checkoutAttemptStorageKey('cashier-1', 'branch-1');
    durableStorage.setItem(key, '{bad json');
    expect(() => getOrCreateCheckoutAttempt(durableStorage, key, 'request', () => 'new-operation-key'))
      .toThrow('POS_PENDING_ATTEMPT_UNREADABLE');
  });
});
