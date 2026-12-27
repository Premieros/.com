import { applyBrandColor, applySurfaceColor } from './brandColor';

export type UiThemeMode = 'light' | 'dark';

export interface UiThemePreset {
  key: string;
  ar: string;
  en: string;
  mode: UiThemeMode;
  brandHue: number;
  brandSat: number;
  surfaceHue: number;
  surfaceSat: number;
  accent?: 'copper' | 'cobalt' | 'ocean' | 'pine' | 'graphite';
  swatch?: string;
}

export const UI_THEME_STORAGE_KEY = 'pos_ui_theme';
export const DEFAULT_UI_THEME = 'premier-refresh-cobalt';

export const DARK_UI_THEME = 'premier-refresh-cobalt-dark';
export const LOCKED_ACCENT = 'cobalt' as const;
export const UI_THEMES: UiThemePreset[] = [
  { key: DEFAULT_UI_THEME, ar: 'بريمير أزرق نهاري', en: 'Premier Blue · Light', mode: 'light', brandHue: 228, brandSat: 67, surfaceHue: 215, surfaceSat: 18, accent: LOCKED_ACCENT, swatch: '#2747c4' },
  { key: DARK_UI_THEME, ar: 'بريمير أزرق ليلي', en: 'Premier Blue · Dark', mode: 'dark', brandHue: 228, brandSat: 67, surfaceHue: 215, surfaceSat: 18, accent: LOCKED_ACCENT, swatch: '#9bb1ff' },
];

// Legacy stored names retain their light/dark preference, not their old accent.
const LEGACY_DARK = new Set(['premier-refresh-copper-dark','premier-dark','ocean','midnight','emerald','royal-purple','ruby','sunset','slate']);
const LEGACY_LIGHT = new Set(['premier-refresh-copper','premier-refresh-ocean','premier-refresh-pine','premier-refresh-graphite','premier-light','paper']);
export function fixedUiTheme(mode: UiThemeMode): UiThemePreset {
  return UI_THEMES[mode === 'dark' ? 1 : 0];
}
export function findUiTheme(key: string | null | undefined): UiThemePreset | undefined {
  if (!key) return undefined;
  if (LEGACY_DARK.has(key)) return fixedUiTheme('dark');
  if (LEGACY_LIGHT.has(key)) return fixedUiTheme('light');
  return UI_THEMES.find((t) => t.key === key);
}

/** Apply a full UI theme preset to the DOM (mode class + accent + brand + surface). */
export function applyUiThemePreset(p: UiThemePreset): void {
  const root = document.documentElement;
  root.classList.toggle('dark', p.mode === 'dark');
  const fixed = fixedUiTheme(p.mode);
  root.setAttribute('data-accent', LOCKED_ACCENT);
  applyBrandColor(fixed.brandHue, fixed.brandSat);
  applySurfaceColor(fixed.surfaceHue, fixed.surfaceSat);
}
