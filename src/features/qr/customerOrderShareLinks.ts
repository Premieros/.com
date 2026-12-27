import { BUNKER_PUBLIC_ORIGIN, PREMIER_PUBLIC_ORIGIN } from '@/lib/publicOrigins';

export function customerOrderShareLinks(link: string) {
  const url = new URL(link);
  const isPremier = url.origin === PREMIER_PUBLIC_ORIGIN && url.pathname === '/' && !url.search && /^#\/qr\/.+/.test(url.hash);
  const isBunker = url.origin === BUNKER_PUBLIC_ORIGIN && url.pathname === '/' && !url.search && !url.hash;
  if ((!isPremier && !isBunker) || url.username || url.password) throw new Error('INVALID_PUBLIC_ORDER_LINK');
  return {
    whatsapp: 'https://wa.me/?text=' + encodeURIComponent(link),
    facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(link),
  };
}
