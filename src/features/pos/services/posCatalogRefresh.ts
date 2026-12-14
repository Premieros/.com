import { onPosCatalogInvalidation } from '@/core/offline/posCatalogInvalidationSignal';
import {
  applyPosCatalogChanges,
  type PosCatalogChanges,
  type PosCatalogSnapshot,
} from './posCatalogChanges';

export const POS_CATALOG_PROBE_MS = 20_000;
type CatalogRows = Omit<PosCatalogSnapshot, 'revision'>;
type RefreshResult = CatalogRows & { revision: string | null };

export async function resolvePosCatalogRefresh(input: {
  previous: PosCatalogSnapshot | null;
  readDelta: (revision: string | null) => Promise<PosCatalogChanges | null>;
  readFull: () => Promise<CatalogRows | null>;
  forceWhenUnavailable: boolean;
}): Promise<RefreshResult | null> {
  const delta = await input.readDelta(input.previous?.revision ?? null).catch(() => null);
  if (delta && input.previous && !delta.full_snapshot && Array.isArray(delta.changes)) {
    if (delta.revision === input.previous.revision && delta.changes.length === 0) return null;
    return applyPosCatalogChanges(input.previous, delta);
  }
  // When revision RPC is unavailable, interval probes must not reload every page.
  // A local product write or reconnect can still explicitly refresh the branch.
  if (!delta && !input.forceWhenUnavailable) return null;
  const rows = await input.readFull().catch(() => null);
  if (!rows) return null;
  if (!delta) return { ...rows, revision: null };
  const after = await input.readDelta(delta.revision).catch(() => null);
  // A catalog replacement spanning multiple pages must have one stable branch revision.
  return after?.revision === delta.revision ? { ...rows, revision: delta.revision } : null;
}

export function installPosCatalogRefresh(branchId: string, refresh: (force: boolean) => Promise<void>): () => void {
  let running = false;
  let pendingForce = false;
  let stopped = false;
  let lastProbe = -Infinity;
  const request = async (force: boolean) => {
    if (stopped || !navigator.onLine || (!force && document.visibilityState === 'hidden')) return;
    if (running) {
      pendingForce ||= force;
      return;
    }
    // Focus+visibility events frequently arrive together; use one lightweight probe.
    if (!force && performance.now() - lastProbe < 1_250) return;
    lastProbe = performance.now();
    running = true;
    try { await refresh(force); }
    catch { /* keep the verified catalog and retry on the next wake */ }
    finally {
      running = false;
      if (pendingForce && !stopped) {
        pendingForce = false;
        void request(true);
      }
    }
  };
  const probe = () => { void request(false); };
  const force = () => { void request(true); };
  const timer = window.setInterval(probe, POS_CATALOG_PROBE_MS);
  const unsubscribe = onPosCatalogInvalidation(branchId, force);
  window.addEventListener('focus', probe);
  window.addEventListener('online', force);
  document.addEventListener('visibilitychange', probe);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    unsubscribe();
    window.removeEventListener('focus', probe);
    window.removeEventListener('online', force);
    document.removeEventListener('visibilitychange', probe);
  };
}
