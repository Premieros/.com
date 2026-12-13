import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const layout = readFileSync('src/components/Layout.tsx', 'utf8');
const dashboard = readFileSync('src/features/dashboard/pages/DashboardEnhancedPage.tsx', 'utf8');
const dashboardData = readFileSync('src/features/dashboard/pages/DashboardDataPage.tsx', 'utf8');
const styles = readFileSync('src/index.css', 'utf8');

describe('Premier motion phase one', () => {
  it('keeps the existing sidebar and NavLink routes and slides accordion content instead of unmounting', () => {
    expect(layout).toContain('data-testid="app-sidebar"');
    expect(layout).toContain('premier-motion-navigation');
    expect(layout).toContain('data-testid={`nav-group-panel-${group}`}');
    expect(layout).toContain('aria-hidden={groupClosed}');
    expect(layout).toContain('tabIndex={groupClosed ? -1 : undefined}');
    expect(layout).not.toContain('{!groupClosed && (');
    expect(layout).toContain('groupClosed ? \'premier-motion-nav-panel--closed\'');
    expect(layout).toContain('aria-expanded={!groupClosed}');
    expect(layout).toContain('toggleAttribute("inert", groupClosed)');
    expect(layout).not.toContain('data-testid="app-sidebar-rail"');
    expect(layout).toContain('data-desktop-collapsed={compactSidebar}');
    expect(layout).toContain("if (event.pointerType === 'mouse') prefetchAppRoute(item.route)");
    expect(layout).toContain("if (event.currentTarget.matches(':focus-visible')) prefetchAppRoute(item.route)");
    expect(layout).toContain('onClick={() => activateSidebarRoute(item.route)}');
    expect(layout).not.toContain('onTouchStart={() => prefetchAppRoute');
  });

  it('replaces the legacy dashboard animation without changing the page layout', () => {
    expect(dashboard).toContain('dashboard-compact-cleanup');
    expect(dashboard).not.toContain('premier-motion-dashboard');
    expect(dashboardData).toContain('data-testid="dashboard-permission-kpis"');
    expect(styles).not.toContain('.premier-motion-dashboard');
    expect(styles).toContain('premier-content-enter');
  });

  it('keeps the CSS-only sidebar reduced-motion behavior', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.dependencies?.gsap).toBeUndefined();
    expect(pkg.dependencies?.['framer-motion']).toBeUndefined();
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styles).toContain('animation: none !important;');
  });
});
