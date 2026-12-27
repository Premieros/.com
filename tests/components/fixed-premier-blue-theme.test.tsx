import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ThemeProvider, useTheme } from '@/context/ThemeContext';
import { findUiTheme, applyUiThemePreset, DEFAULT_UI_THEME, DARK_UI_THEME } from '@/lib/themes';

function Controls() {
  const { theme, uiTheme, accent, toggleTheme, setAccent, setUiTheme, applySystemTheme } = useTheme();
  return <><output data-testid="mode">{theme}:{uiTheme}:{accent}</output>
    <button onClick={toggleTheme}>Toggle</button><button onClick={()=>setAccent('copper')}>Legacy accent</button>
    <button onClick={()=>setUiTheme('emerald')}>Legacy theme</button><button onClick={()=>applySystemTheme('light')}>Server mode</button></>;
}
beforeEach(()=>{localStorage.clear();document.documentElement.removeAttribute('data-accent');document.documentElement.classList.remove('dark');});
afterEach(()=>{cleanup();localStorage.clear();document.documentElement.removeAttribute('data-accent');document.documentElement.classList.remove('dark');document.documentElement.removeAttribute('style');});

it('normalizes saved legacy palettes to blue but keeps the selected light/dark mode',()=>{
  localStorage.setItem('vessa_accent','copper');localStorage.setItem('pos_ui_theme','premier-refresh-copper-dark');
  localStorage.setItem('pos_theme','light');localStorage.setItem('pos_theme_preference_locked','1');
  render(<ThemeProvider><Controls/></ThemeProvider>);
  expect(screen.getByTestId('mode')).toHaveTextContent(`light:${DEFAULT_UI_THEME}:cobalt`);
  expect(document.documentElement).toHaveAttribute('data-accent','cobalt');
  expect(localStorage.getItem('vessa_accent')).toBe('cobalt');
  expect(localStorage.getItem('pos_ui_theme')).toBe(DEFAULT_UI_THEME);
  expect(localStorage.getItem('pos_theme_preference_locked')).toBe('1');
  const brand=document.documentElement.style.getPropertyValue('--brand-600');
  fireEvent.click(screen.getByText('Legacy accent'));
  expect(document.documentElement.style.getPropertyValue('--brand-600')).toBe(brand);
  fireEvent.click(screen.getByText('Toggle'));
  expect(screen.getByTestId('mode')).toHaveTextContent(`dark:${DARK_UI_THEME}:cobalt`);
  expect(document.documentElement).toHaveClass('dark');
  expect(document.documentElement).toHaveAttribute('data-accent','cobalt');
  fireEvent.click(screen.getByText('Legacy theme'));
  expect(screen.getByTestId('mode')).toHaveTextContent(`dark:${DARK_UI_THEME}:cobalt`);
  fireEvent.click(screen.getByText('Server mode'));
  expect(screen.getByTestId('mode')).toHaveTextContent(`light:${DEFAULT_UI_THEME}:cobalt`);
});

it('maps previous dark themes even without a saved mode and guards direct preset application',()=>{
  localStorage.setItem('pos_ui_theme','royal-purple');
  render(<ThemeProvider><Controls/></ThemeProvider>);
  expect(screen.getByTestId('mode')).toHaveTextContent(`dark:${DARK_UI_THEME}:cobalt`);
  const p=findUiTheme('premier-refresh-copper')!;
  applyUiThemePreset({...p,accent:'copper',brandHue:19,brandSat:72});
  expect(document.documentElement).toHaveAttribute('data-accent','cobalt');
  expect(document.documentElement.style.getPropertyValue('--brand-600')).not.toBe('168 72 28');
});
