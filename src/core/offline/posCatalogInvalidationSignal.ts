const EVENT = 'premier:pos-catalog-invalidated';
const STORAGE = 'premier:pos-catalog-invalidated:';

export function signalPosCatalogInvalidation(branchId?: string | null): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: branchId || null }));
  try {
    // Storage events deliver the pulse to other tabs on this device without
    // requiring a persistent BroadcastChannel, e.g. a cashier popup.
    const key = STORAGE + (branchId || '*');
    window.localStorage.setItem(key, '1');
    window.localStorage.removeItem(key);
  } catch { /* same-tab delivery and server checks still work */ }
}

export function onPosCatalogInvalidation(branchId: string, notify: () => void): () => void {
  const local = (event: Event) => {
    const scope = (event as CustomEvent<string | null>).detail;
    if (!scope || scope === branchId) notify();
  };
  const sibling = (event: StorageEvent) => {
    if (event.newValue === '1' && (event.key === STORAGE + branchId || event.key === STORAGE + '*')) notify();
  };
  window.addEventListener(EVENT, local);
  window.addEventListener('storage', sibling);
  return () => {
    window.removeEventListener(EVENT, local);
    window.removeEventListener('storage', sibling);
  };
}
