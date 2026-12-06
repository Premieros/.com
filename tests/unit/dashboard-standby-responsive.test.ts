import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const standby = readFileSync('src/features/dashboard/components/DashboardStandbyBar.tsx', 'utf8');

describe('DashboardStandbyBar responsive layout', () => {
  it('keeps the idle welcome layer in normal flow and avoids oversized md 3-column minimums that clip at 768px', () => {
    expect(standby).not.toContain('md:grid-cols-[minmax(220px');
    expect(standby).toContain('xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)_minmax(0,0.9fr)]');
    expect(standby).toMatch(/aria-hidden=\{showEvent\}[\s\S]*?\brelative grid\b/);
  });
});
