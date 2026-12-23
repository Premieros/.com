import { useLayoutEffect, useRef } from 'react';

/** Fit the row viewport between the page controls and the bottom of the browser viewport. */
export function useTableViewport(enabled = true) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    const main = root?.closest<HTMLElement>('[data-testid="app-main"]');
    if (!enabled || !root || !main || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const naturalScroll = window.matchMedia('(max-width: 639px), (max-width: 1023px) and (pointer: coarse)');

    const measure = () => {
      // Native page scrolling on phones and touch tablets avoids resize/scroll
      // feedback when browser chrome or the keyboard changes the viewport.
      if (naturalScroll.matches) {
        root.style.removeProperty('--table-rows-height');
        return;
      }
      const viewport = [...root.querySelectorAll<HTMLElement>('[data-table-viewport]')]
        .find((element) => element.getClientRects().length > 0);
      if (!viewport) return;
      const bounds = viewport.getBoundingClientRect();
      // getBoundingClientRect() already returns viewport-relative coordinates.
      // Subtracting window.scrollY again can shrink the table to its minimum.
      // Reserve room for the table's own footer, not the entire page's height.
      const tableFooter = root.querySelector<HTMLElement>('[data-testid="data-table-footer"]');
      const footerHeight = tableFooter?.getBoundingClientRect().height ?? 0;
      const available = Math.max(144, Math.floor(window.innerHeight - bounds.top - footerHeight - 16));
      const next = `${available}px`;
      if (root.style.getPropertyValue('--table-rows-height') !== next) {
        root.style.setProperty('--table-rows-height', next);
      }
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    const observer = new ResizeObserver(schedule);
    observer.observe(main);
    observer.observe(root);
    window.addEventListener('resize', schedule);
    naturalScroll.addEventListener('change', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      naturalScroll.removeEventListener('change', schedule);
      root.style.removeProperty('--table-rows-height');
    };
  }, [enabled]);

  return ref;
}
