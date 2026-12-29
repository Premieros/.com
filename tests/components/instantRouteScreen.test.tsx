import { describe, expect, it, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';

vi.mock('@/lib/branchScope', () => ({
  useBranchScope: () => ({
    branches: [{ id: 'a', name: 'A', name_en: 'A' }],
    selectedBranchIds: ['a'],
    selectedBranchSet: new Set(['a']),
    scopeKey: 'a',
  }),
}));
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';

type Item = { id: string; branch_id: string; name: string };
const columns: Column<Item>[] = [
  { key: 'name', header: 'Customer', render: (row) => row.name },
];
const data: Item[] = [
  { id: '1', branch_id: 'a', name: 'Sensitive customer record' },
];

describe('immediate navigation screen layout', () => {
  it('retains the protected app Layout when a page bundle is loading', () => {
    const routes = readFileSync('src/app/routes.tsx', 'utf8');
    expect(routes).toContain('<Layout><Suspense fallback={<RouteContentFallback />}>{children}</Suspense></Layout>');
    expect(routes).toContain('data-testid="route-content-loading"');
    expect(routes).toContain('aria-busy="true"');
    // Startup authentication loading stays distinct; no bypass of ProtectedRoute.
    expect(routes).toContain('if (loading || rolesLoading || modulesLoading) return <PageLoader />;');
  });

  it('prefetches frequent list-screen bundles on navigation intent', () => {
    const prefetch = readFileSync('src/core/navigation/prefetch.ts', 'utf8');
    expect(prefetch).toContain('[APP_ROUTES.sales]');
    expect(prefetch).toContain('[APP_ROUTES.customers]');
    expect(prefetch).toContain('[APP_ROUTES.stockCounts]');
    expect(prefetch).toContain('prefetched.add(baseRoute)');
  });

  it('shows bold table headings and stable placeholder rows on first fetch, never stale records', () => {
    render(<DataTable columns={columns} data={data} loading showCheckbox tableId="initial-skeleton-test" />);
    expect(screen.getByTestId('table-loading')).toHaveAttribute('aria-busy', 'true');
    const skeleton = screen.getByTestId('data-table-loading-skeleton');
    expect(skeleton).toHaveTextContent('Customer');
    expect(skeleton.querySelectorAll('tbody tr')).toHaveLength(7);
    expect(screen.queryByText('Sensitive customer record')).not.toBeInTheDocument();
  });

  it('displays authorized records without loading placeholders once loaded', () => {
    render(<DataTable columns={columns} data={data} loading={false} tableId="loaded-test" />);
    expect(screen.queryByTestId('table-loading')).not.toBeInTheDocument();
    expect(screen.getAllByText('Sensitive customer record').length).toBeGreaterThan(0);
  });
});


describe('stable mobile loading and feedback', () => {
  it('uses central motion-aware skeletons for both presentations, without actionable or stale rows', () => {
    const { rerender } = render(<DataTable columns={columns} data={data} loading showCheckbox enableExport />);
    const loading = screen.getByRole('status', { name: 'Loading table data' });
    expect(loading).toHaveAttribute('aria-busy', 'true');
    const mobile = within(loading).getByTestId('data-table-mobile-loading');
    expect(mobile.children).toHaveLength(5);
    const placeholders = within(loading).getAllByTestId('skeleton-placeholder');
    expect(placeholders).toHaveLength(24);
    placeholders.forEach(line => {
      expect(line).toHaveAttribute('aria-hidden', 'true');
      expect(line.classList.contains('motion-safe:animate-pulse')).toBe(true);
      expect(line.classList.contains('animate-pulse')).toBe(false);
    });
    expect(within(loading).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('Sensitive customer record')).not.toBeInTheDocument();
    rerender(<DataTable columns={columns} data={data} loading={false} error="Unable to load" showCheckbox />);
    expect(screen.getByTestId('table-error')).toHaveTextContent('Unable to load');
    expect(screen.queryByTestId('table-loading')).not.toBeInTheDocument();
    expect(screen.queryByText('Sensitive customer record')).not.toBeInTheDocument();
    rerender(<DataTable columns={columns} data={data} loading={false} showCheckbox />);
    expect(screen.queryByTestId('table-error')).not.toBeInTheDocument();
    expect(screen.getAllByText('Sensitive customer record').length).toBeGreaterThan(0);
  });

  it('keeps click acknowledgement separate from pending and disables scale for reduced motion', () => {
    const clicked = vi.fn();
    const { rerender } = render(<Button onClick={clicked} busyLabel="Saving">Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.classList.contains('motion-safe:active:scale-[0.98]')).toBe(true);
    expect(button.classList.contains('active:scale-[0.98]')).toBe(false);
    fireEvent.click(button);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('data-pressed', 'true');
    expect(button).not.toHaveAttribute('data-pending');
    rerender(<Button onClick={clicked} busy busyLabel="Saving">Save</Button>);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('data-pending', 'true');
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(clicked).toHaveBeenCalledTimes(1);
  });
});
