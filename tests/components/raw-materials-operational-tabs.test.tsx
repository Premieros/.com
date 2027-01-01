import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RawMaterialsPage } from '@/features/manufacturing/pages/RawMaterialsPage';
import { clearPaginatedRowsSessionCache } from '@/hooks/usePaginatedRows';

const fixture = vi.hoisted(() => ({
  branch: 'branch-a' as string | null,
  branches: [{ id: 'branch-a', name: 'A', is_active: true }, { id: 'branch-b', name: 'B', is_active: true }],
  from: vi.fn(),
  calls: [] as { table: string; branch: unknown; from: number; to: number }[],
  fail: false,
  allowAdjust: false,
  adjust: vi.fn(),
  show: vi.fn(),
  delay: null as null | ((result: unknown) => void),
}));
vi.mock('@/api', () => ({ supabase: { from: fixture.from }, inventory: { adjustRawStock: fixture.adjust } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user-a' } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (key: string) => key }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: fixture.show }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => fixture.allowAdjust }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => fixture.branch }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: fixture.branches, loading: false }) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }));
vi.mock('@/components/WorkspaceToolbar', () => ({ WorkspaceControls: ({children}: {children?: ReactNode}) => <div>{children}</div> }));
vi.mock('@/components/design/renderPremierDesktopTable', () => ({ renderPremierDesktopTable: () => null }));
vi.mock('@/components/design', () => ({
  DesignSurface: ({children}: {children?: ReactNode}) => <main>{children}</main>,
  DesignPageHeader: () => null,
  DesignSearch: () => null,
  DesignPanel: ({children}: {children?: ReactNode}) => <section>{children}</section>,
  DesignPagination: ({hasMore, onLoadMore}: {hasMore?: boolean; onLoadMore: () => void}) => hasMore ? <button onClick={onLoadMore}>Load more</button> : null,
}));
vi.mock('@/components/DataTable', () => ({
  DataTable: ({data, columns, loading, error}: {data: {id: string}[]; columns: {key: string; render?: (row: {id: string}) => ReactNode}[]; loading?: boolean; error?: string | null}) => loading ? <p>Loading rows</p> : error ? <p role="alert">{error}</p> : <ul>{data.map((r) => <li key={r.id}>{r.id}{fixture.allowAdjust && columns.find(c => c.key === 'actions')?.render?.(r)}</li>)}</ul>,
}));
vi.mock('@/components/Modal', () => ({ Modal: ({open, title, children}: {open: boolean; title: string; children?: ReactNode}) => open ? <div role="dialog" aria-label={title}>{children}</div> : null }));
vi.mock('@/components/ConfirmDialog', () => ({ ConfirmDialog: () => null }));

function rows(table: string, branch: unknown, from: number, to: number) {
  if (table !== 'raw_material_inventory' && table !== 'raw_material_batches') return [];
  const prefix = table === 'raw_material_inventory' ? 'stock' : 'batch';
  const count = branch === 'branch-a' ? 205 : 1;
  return Array.from({ length: Math.max(0, Math.min(to + 1, count) - from) }, (_, i) => ({
    id: prefix + '-' + branch + '-' + (from + i), branch_id: branch, raw_material_id: 'fixture-material', quantity: 5, created_at: '2026-12-01T00:00:00Z',
  }));
}
beforeEach(() => {
  clearPaginatedRowsSessionCache();
  fixture.branch = 'branch-a'; fixture.fail = false; fixture.delay = null; fixture.calls = [];
  fixture.allowAdjust = false; fixture.show.mockClear(); fixture.adjust.mockReset().mockResolvedValue({ data: { success: true }, error: null });
  fixture.from.mockReset().mockImplementation((table: string) => {
    let branch: unknown = null; let after = false;
    const q = {
      select: () => q, eq: (key: string, value: unknown) => { if (key === 'branch_id') branch = value; return q; },
      in: (key: string, value: unknown) => { if (key === 'branch_id') branch = value; return q; },
      order: () => q, or: () => { after = true; return q; },
      then: (resolve: (result: unknown) => void) => resolve({ data: rows(table, branch, 0, 99), error: null, status: 200 }),
      range: (from: number, to: number) => {
        fixture.calls.push({ table, branch, from, to });
        if (fixture.fail && table === 'raw_material_inventory') return Promise.resolve({ data: null, error: { message: 'Failed to fetch' }, status: 500 });
        const response = { data: rows(table, branch, after ? 100 : from, after ? 100 + to : to), error: null, status: 200 };
        if (fixture.delay && table === 'raw_material_inventory' && branch === 'branch-a') return new Promise(resolve => { fixture.delay = resolve; });
        return Promise.resolve(response);
      },
    };
    return q;
  });
});
afterEach(cleanup);
describe('raw materials operational tab reads', () => {
  it('does not fetch stock or batches until the matching tab is opened, then pages the selected branch', async () => {
    render(<RawMaterialsPage />);
    await waitFor(() => expect(fixture.from.mock.calls.map(c => c[0])).toContain('measurement_units'));
    expect(fixture.from.mock.calls.map(c => c[0])).not.toContain('raw_material_inventory');
    expect(fixture.from.mock.calls.map(c => c[0])).not.toContain('raw_material_batches');
    fireEvent.click(screen.getByRole('button', { name: 'stockByBranch' }));
    await screen.findByText('stock-branch-a-99');
    expect(screen.queryByText('stock-branch-a-100')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('stock-branch-a-199');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('stock-branch-a-204');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(fixture.calls.filter(c => c.table === 'raw_material_inventory')).toEqual([
      { table: 'raw_material_inventory', branch: 'branch-a', from: 0, to: 100 },
      { table: 'raw_material_inventory', branch: 'branch-a', from: 100, to: 200 },
      { table: 'raw_material_inventory', branch: 'branch-a', from: 200, to: 300 },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'batches' }));
    await screen.findByText('batch-branch-a-99');
    expect(fixture.calls.filter(c => c.table === 'raw_material_batches')[0].branch).toBe('branch-a');
  });
  it('shows failure distinctly and retries only the requested stock tab', async () => {
    fixture.fail = true;
    render(<RawMaterialsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'stockByBranch' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('stock-branch-a-0')).toBeNull();
    fixture.fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('stock-branch-a-0');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('does not convert a cleared physical adjustment into zero, but accepts explicitly entered zero', async () => {
    fixture.allowAdjust = true;
    render(<RawMaterialsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'stockByBranch' }));
    const first = await screen.findByText('stock-branch-a-0');
    fireEvent.click(within(first).getByTitle('adjustRawStock'));
    const dialog = within(await screen.findByRole('dialog', { name: 'adjustRawStock' }));
    const quantity = dialog.getByRole('spinbutton');
    fireEvent.change(quantity, { target: { value: '' } });
    fireEvent.click(dialog.getByRole('button', { name: 'save' }));
    expect(fixture.adjust).not.toHaveBeenCalled();
    fireEvent.change(quantity, { target: { value: '1e309' } });
    fireEvent.click(dialog.getByRole('button', { name: 'save' }));
    expect(fixture.adjust).not.toHaveBeenCalled();
    fireEvent.change(quantity, { target: { value: '0' } });
    fireEvent.click(dialog.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(fixture.adjust).toHaveBeenCalledWith(expect.objectContaining({ p_new_quantity: 0, p_branch_id: 'branch-a' })));
    expect(fixture.adjust).toHaveBeenCalledOnce();
  });
  it('preserves explicit authorized branch/all selection and resets it when the header changes', async () => {
    const view = render(<RawMaterialsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'stockByBranch' }));
    await screen.findByText('stock-branch-a-0');
    const branchSelect = screen.getByRole('combobox', { name: 'branch' });
    fireEvent.change(branchSelect, { target: { value: 'branch-b' } });
    await screen.findByText('stock-branch-b-0');
    fireEvent.change(branchSelect, { target: { value: '' } });
    await screen.findByText('stock-branch-a,branch-b-0');
    expect(fixture.calls.filter(c => c.table === 'raw_material_inventory').slice(-1)[0]?.branch).toEqual(['branch-a', 'branch-b']);
    fixture.branch = 'branch-b';
    view.rerender(<RawMaterialsPage />);
    await screen.findByText('stock-branch-b-0');
    expect(branchSelect).toHaveValue('branch-b');
    expect(screen.queryByText('stock-branch-a,branch-b-0')).toBeNull();
  });
  it('retires delayed previous-branch rows after a header change', async () => {
    fixture.delay = () => {};
    const view = render(<RawMaterialsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'stockByBranch' }));
    await waitFor(() => expect(fixture.calls.some(c => c.table === 'raw_material_inventory' && c.branch === 'branch-a')).toBe(true));
    const resolveA = fixture.delay!;
    fixture.branch = 'branch-b'; fixture.delay = null;
    view.rerender(<RawMaterialsPage />);
    await screen.findByText('stock-branch-b-0');
    await act(async () => { resolveA({ data: rows('raw_material_inventory','branch-a',0,100), error: null, status: 200 }); });
    expect(screen.queryByText('stock-branch-a-0')).toBeNull();
    expect(screen.getByText('stock-branch-b-0')).toBeTruthy();
  });
});
