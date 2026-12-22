import { useEffect, useState } from 'react';

export function useDesktopPresentation(enabled: boolean) {
  const query = '(min-width: 640px)';
  const [desktop, setDesktop] = useState(() => typeof window === 'undefined' || !window.matchMedia || window.matchMedia(query).matches);
  useEffect(() => {
    if (!enabled || !window.matchMedia) return;
    const media = window.matchMedia(query);
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [enabled]);
  return enabled && desktop;
}

