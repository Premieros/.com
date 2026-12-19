export interface StoredCheckoutAttempt {
  fingerprint: string;
  operationKey: string;
}

export interface CheckoutAttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function checkoutAttemptStorageKey(ownerId: string, branchId: string): string {
  return `premier:pos:pending-sale:v1:${encodeURIComponent(ownerId)}:${encodeURIComponent(branchId)}`;
}

export function getOrCreateCheckoutAttempt(
  storage: CheckoutAttemptStorage | null,
  storageKey: string,
  fingerprint: string,
  createOperationKey: () => string,
): StoredCheckoutAttempt {
  const raw = storage?.getItem(storageKey);
  if (raw !== null && raw !== undefined) {
    let existing: StoredCheckoutAttempt;
    try {
      existing = JSON.parse(raw) as StoredCheckoutAttempt;
    } catch {
      throw new Error('POS_PENDING_ATTEMPT_UNREADABLE');
    }
    if (!existing.fingerprint || !existing.operationKey) throw new Error('POS_PENDING_ATTEMPT_UNREADABLE');
    if (existing.fingerprint !== fingerprint) throw new Error('POS_PENDING_ATTEMPT_UNRESOLVED');
    return existing;
  }

  const attempt = { fingerprint, operationKey: createOperationKey() };
  storage?.setItem(storageKey, JSON.stringify(attempt));
  return attempt;
}

export function hasStoredCheckoutAttempt(storage: CheckoutAttemptStorage | null, storageKey: string): boolean {
  try { return storage?.getItem(storageKey) != null; }
  catch { return true; }
}

export function clearCheckoutAttempt(
  storage: CheckoutAttemptStorage | null,
  storageKey: string,
  fingerprint: string,
  operationKey: string,
): void {
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw) return;
    const current = JSON.parse(raw) as StoredCheckoutAttempt;
    if (current.fingerprint === fingerprint && current.operationKey === operationKey) storage?.removeItem(storageKey);
  } catch {
    // Keep an unreadable marker so an ambiguous sale cannot silently get a new key.
  }
}

export function browserCheckoutStorage(): CheckoutAttemptStorage | null {
  if (typeof window === 'undefined') return null;
  try { return window.localStorage; }
  catch { return null; }
}

export function checkoutRejectionConfirmsNoSale(error?: string): boolean {
  return error !== 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD'
    && error !== 'IDEMPOTENCY_KEY_OWNER_MISMATCH';
}
