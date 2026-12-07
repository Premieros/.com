import { BUNKER_BRANCH, BUNKER_PUBLIC_ORIGIN, PREMIER_PUBLIC_ORIGIN } from '@/lib/publicOrigins';

export function customerOrderQrUrl(branchId: string, token: string): string {
  if (branchId === BUNKER_BRANCH) return `${BUNKER_PUBLIC_ORIGIN}/`;
  return `${PREMIER_PUBLIC_ORIGIN}/#/qr/${encodeURIComponent(token)}`;
}
