import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Theme } from '../lib/types';
import { findUiTheme, fixedUiTheme, LOCKED_ACCENT, UI_THEME_STORAGE_KEY, applyUiThemePreset } from '../lib/themes';

export const THEME_STORAGE_KEY = 'pos_theme';
export const THEME_PREFERENCE_LOCK_KEY = 'pos_theme_preference_locked';
export const VESSA_ACCENT_STORAGE_KEY = 'vessa_accent';

export type VessaAccent = 'copper' | 'cobalt' | 'ocean' | 'pine' | 'graphite';


interface ThemeContextValue {
  theme: Theme;
  setTheme: (t: Theme) => void;
  applySystemTheme: (t: Theme) => void;
  toggleTheme: () => void;
  saveThemePreference: () => void;
  uiTheme: string;
  setUiTheme: (key: string) => void;
  accent: VessaAccent;
  setAccent: (accent: VessaAccent) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function hasLockedThemePreference(): boolean {
  return localStorage.getItem(THEME_PREFERENCE_LOCK_KEY) === '1';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    return findUiTheme(localStorage.getItem(UI_THEME_STORAGE_KEY))?.mode ?? 'light';
  });
  const uiTheme = fixedUiTheme(theme).key;
  const accent = LOCKED_ACCENT;

  useEffect(() => {
    applyUiThemePreset(fixedUiTheme(theme));
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    localStorage.setItem(UI_THEME_STORAGE_KEY, uiTheme);
    localStorage.setItem(VESSA_ACCENT_STORAGE_KEY, accent);
  }, [theme, uiTheme, accent]);

  const lockThemePreference = useCallback(() => {
    localStorage.setItem(THEME_PREFERENCE_LOCK_KEY, '1');
  }, []);

  const setTheme = useCallback((t: Theme) => {
    lockThemePreference();
    setThemeState(t);
  }, [lockThemePreference]);

  const applySystemTheme = useCallback((t: Theme) => {
    setThemeState(t);
  }, []);

  const toggleTheme = useCallback(() => {
    lockThemePreference();
    setThemeState((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, [lockThemePreference]);

  const setAccent = useCallback((nextAccent: VessaAccent) => {
    // Keep the public context API compatible with old callers, without allowing
    // a legacy theme or stored accent to overwrite the fixed brand colour.
    if (nextAccent !== LOCKED_ACCENT) return;
    document.documentElement.setAttribute('data-accent', LOCKED_ACCENT);
    localStorage.setItem(VESSA_ACCENT_STORAGE_KEY, LOCKED_ACCENT);
  }, []);

  const setUiTheme = useCallback((key: string) => {
    const p = findUiTheme(key);
    if (!p) return;
    lockThemePreference();
    setThemeState(p.mode);
  }, [lockThemePreference]);

  const saveThemePreference = useCallback(() => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    localStorage.setItem(UI_THEME_STORAGE_KEY, uiTheme);
    localStorage.setItem(VESSA_ACCENT_STORAGE_KEY, accent);
    lockThemePreference();
  }, [theme, uiTheme, accent, lockThemePreference]);

  const value = useMemo(
    () => ({ theme, setTheme, applySystemTheme, toggleTheme, uiTheme, setUiTheme, saveThemePreference, accent, setAccent }),
    [theme, setTheme, applySystemTheme, toggleTheme, uiTheme, setUiTheme, saveThemePreference, accent, setAccent]
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
