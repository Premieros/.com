// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8');

function scope(selector: string) {
  const start = css.indexOf(selector + ' {');
  return css.slice(start, css.indexOf('}', start));
}

function luminance(tokens: string, name: string) {
  const match = tokens.match(new RegExp(`--ui-${name}: (\\d+) (\\d+) (\\d+);`));
  if (!match) throw new Error(`Missing color token: ${name}`);
  return match.slice(1).map(Number).map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
}

function contrast(tokens: string, text: string, background: string) {
  const foreground = luminance(tokens, text);
  const backdrop = luminance(tokens, background);
  return (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05);
}

describe('semantic contrast for operational labels and actions', () => {
  for (const [mode, selector] of [['light', ':root'], ['dark', '.dark']] as const) {
    it(`keeps text readable in ${mode} mode`, () => {
      const tokens = scope(selector);
      for (const surface of ['page', 'page-alt', 'surface', 'surface-raised']) {
        expect(contrast(tokens, 'subtle', surface), `subtle on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const type of ['success', 'warning', 'danger']) {
        expect(contrast(tokens, type, `${type}-soft`), `${type} badge`).toBeGreaterThanOrEqual(4.5);
        for (const state of [type, `${type}-hover`, `${type}-active`]) {
          expect(contrast(tokens, `${type}-fg`, state), state).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});
