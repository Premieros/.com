import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const standby = readFileSync('src/features/dashboard/components/DashboardStandbyBar.tsx', 'utf8');

describe('DashboardStandbyBar responsive layout', () => {
  it('keeps the idle welcome layer in normal flow and avoids oversized md 3-column minimums that clip at 768px', () => {
    expect(standby).not.toContain('md:grid-cols-[minmax(220px');
    expect(standby).toContain('xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)_minmax(0,0.9fr)]');
    expect(standby).toMatch(/aria-hidden=\{showEvent\}[\s\S]*?\brelative grid\b/);
  });
  it('only opens a filtered audit channel for a visible single-branch activity panel', () => {
    expect(standby).toMatch(/if \(!canViewAudit \|\| !user\?\.id \|\| !panelOpen \|\| !pageVisible\) return;/);
    expect(standby).toMatch(/if \(!branchFilter\) \{[\s\S]*?clearInterval\(timer\)[\s\S]*?\.channel/);
    expect(standby).toContain('filter: `branch_id=eq.${branchFilter}`');
    expect(standby).toContain('removeChannel(channel)');
  });
});
