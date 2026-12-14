import { saveOfflineCache } from './offlineStorage';
import { signalPosCatalogInvalidation } from './posCatalogInvalidationSignal';

const LOCAL_PRODUCT_PREFIX = 'pos_offline_products_cache_v1_';
const LOCAL_CATEGORY_PREFIX = 'pos_offline_categories_cache_v1_';

/**
 * Invalidate both POS catalog cache layers after catalog mutations.
 * Both catalog caches support branch scope. An explicitly unscoped caller
 * retains the legacy all-branches invalidation.
 */
export async function invalidatePosCatalogCache(branchId?: string | null): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      if (branchId) {
        localStorage.removeItem(`${LOCAL_PRODUCT_PREFIX}${branchId}`);
        localStorage.removeItem(`${LOCAL_CATEGORY_PREFIX}${branchId}`);
      } else {
        const keys: string[] = [];
        for (let i = 0; i < localStorage.length; i += 1) {
          const key = localStorage.key(i);
          if (key && (key.startsWith(LOCAL_PRODUCT_PREFIX) || key.startsWith(LOCAL_CATEGORY_PREFIX))) {
            keys.push(key);
          }
        }
        keys.forEach((key) => localStorage.removeItem(key));
      }
    }
  } catch (err) {
    console.warn('[POS cache] Failed to clear localStorage catalog cache', err);
  }

  try {
    await Promise.all([
      saveOfflineCache('products', [], branchId || undefined),
      saveOfflineCache('categories', [], branchId || undefined),
    ]);
  } catch (err) {
    console.warn('[POS cache] Failed to clear IndexedDB catalog cache', err);
  } finally {
    signalPosCatalogInvalidation(branchId);
  }
}
