import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const header = read('src/components/PageHeader.tsx');
const surface = read('src/components/design/DesignSurface.tsx');
const sales = read('src/features/trade/pages/SalesPage.tsx');
const layout = read('src/components/Layout.tsx');
const frame = read('src/components/premierWorkspaceClivo.css');
const dataTable = read('src/components/DataTable.tsx');

describe('compact above-table page controls', () => {
  it('uses one Premier frame dimension contract across route families', () => {
    expect(frame).toContain('--premier-header-height: 56px');
    expect(frame).toContain('block-size: var(--premier-header-height)');
    expect(frame).toContain('--premier-content-top: 68px');
    expect(frame).toContain('padding-block-start: var(--premier-content-top)');
    expect(frame).toContain('--premier-sidebar-width: 224px');
    expect(frame).toContain('--premier-sidebar-rail: 64px');
    expect(layout).toContain('desktopSidebarPreference ?? false');
    expect(layout).not.toContain('desktopSidebarPreference ?? (fluidWorkspace || centerWorkspace)');
    expect(layout).not.toContain('data-testid="header-pos-shortcut"');
  });

  it('compacts the shared title, buttons and whitespace without clipping actions', () => {
    expect(header).toContain('sm:grid-cols-[minmax(0,1fr)_minmax(0,auto)]');
    expect(header).toContain('data-testid="page-header"');
    expect(header).toContain('sm:overflow-x-auto sm:overscroll-x-contain');
    expect(surface).toContain("'min-w-0 space-y-2'");
    const appHeader = layout.slice(layout.indexOf('<header'), layout.indexOf('</header>'));
    expect(appHeader).toContain('data-testid="contextual-header-controls"');
    expect(appHeader).not.toContain('testId="workspace-filters"');
    const pageControls = layout.slice(layout.indexOf('data-testid="page-top-controls"'), layout.indexOf('<WorkspaceToolbarTarget.Provider'));
    expect(pageControls).toContain('testId="workspace-filters"');
    expect(pageControls).toContain('data-testid="workspace-actions" className="workspace-inline-actions');
    expect(pageControls).not.toContain('testId="workspace-actions"');
    expect(layout).not.toContain('data-testid="app-bottom-footer"');
    expect(header).toContain('className="sr-only"');
  });

  it('scrolls rows inside a bounded table and hands vertical scrolling back to the page while keeping labels and the footer visible', () => {
    expect(dataTable).toContain('data-testid="data-table-scroll"');
    expect(dataTable).toContain('overflow-auto overscroll-x-contain overscroll-y-auto');
    expect(dataTable).toContain('data-testid="data-table-mobile-rows" className="space-y-3"');
    // Phone rows now belong to the natural document flow, not a second
    // bounded vertical scroller. Actual touch swipes are verified in e2e.
    expect(dataTable).not.toContain('overflow-y-auto overscroll-y-auto pe-1');
    expect(dataTable).not.toContain('overflow-auto overscroll-contain');
    expect(dataTable).not.toContain('overflow-y-auto overscroll-contain');
    expect(dataTable).toContain('data-table-viewport');
    expect(dataTable).toContain('<tfoot className="sticky bottom-0');
    expect(dataTable).toContain('sticky top-0 z-20');
    expect(dataTable).toContain('font-extrabold uppercase');
    expect(dataTable).toContain('data-testid="data-table-footer"');
    expect(dataTable).toContain('renderOpenFilterPanel()');
    expect(dataTable).toContain('data-testid="data-table-filter-menu"');
    expect(dataTable).toContain('setOpenFilterKey');
    expect(dataTable).toContain('displayData.reduce((acc, row)');
    expect(dataTable).toContain('displayData.length');
    expect(sales).toContain("key: 'total'");
    expect(sales).toContain("key: 'paid_amount'");
    expect(sales).toContain('branch_ids: branchScope.selectedBranchIds');
  });

  it('keeps invoice search visible but moves optional filters out of the above-table area', () => {
    expect(sales).toContain('data-testid="sales-search"');
    expect(sales).toContain('data-testid="sales-toggle-filters"');
    expect(sales).toContain('aria-expanded={showViewFilters}');
    expect(sales).toContain('showViewFilters && (');
    expect(sales).toContain('data-testid="sales-view-date"');
    expect(sales).toContain('testId="sales-table-panel"');
    expect(sales).toContain('onRowClick={openViewSale}');
    expect(sales).toContain('branch_ids: branchScope.selectedBranchIds');
  });
});
