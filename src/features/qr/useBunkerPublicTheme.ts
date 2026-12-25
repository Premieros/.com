import { useEffect, useState } from 'react';
import { supabase } from '@/api';

/** BUNKER storefront theme is published per branch, not taken from a guest's admin preferences. */
export function useBunkerPublicTheme(isBunker: boolean): 'light' | 'dark' {
  const [mode, setMode] = useState<'light' | 'dark'>('dark');
  useEffect(() => {
    if (!isBunker) return;
    let active = true;
    void supabase.rpc('branch_website_theme_public', { p_slug: 'bunker' })
      .then(({ data, error }) => {
        if (active && !error && (data === 'light' || data === 'dark')) setMode(data);
      });
    return () => { active = false; };
  }, [isBunker]);
  return mode;
}

/** Guest preference stays on this device, never updates branch settings. */
const guestThemeKey = 'premier:bunker:customer-theme';
const guestThemeEvent = 'premier:bunker:customer-theme-change';
function readGuestTheme(): 'light' | 'dark' | null {
  try { const value = sessionStorage.getItem(guestThemeKey); return value === 'light' || value === 'dark' ? value : null; }
  catch { return null; }
}
export function useBunkerCustomerTheme(isBunker: boolean) {
  const published = useBunkerPublicTheme(isBunker);
  const [override, setOverride] = useState(readGuestTheme);
  useEffect(() => {
    if (!isBunker) return;
    const sync = (event: Event) => { const value = (event as CustomEvent<'light' | 'dark'>).detail; if (value === 'light' || value === 'dark') setOverride(value); };
    window.addEventListener(guestThemeEvent, sync);
    return () => window.removeEventListener(guestThemeEvent, sync);
  }, [isBunker]);
  function toggle() {
    const value = (override ?? published) === 'dark' ? 'light' : 'dark';
    setOverride(value);
    try { sessionStorage.setItem(guestThemeKey, value); } catch { /* The current page still updates. */ }
    window.dispatchEvent(new CustomEvent(guestThemeEvent, { detail: value }));
  }
  return { mode: isBunker ? override ?? published : published, toggle };
}
