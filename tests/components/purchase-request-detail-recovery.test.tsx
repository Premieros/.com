import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ details: vi.fn(), show: vi.fn() }));
vi.mock('@/api', () => ({
  supabase: { from: (table: string) => {
    const builder = {
      select: () => builder,
      order: () => Promise.resolve({ data: [], error: null }),
      eq: (_column: string, value: string) => table === 'purchase_request_items' ? mocks.details(value) : builder,
    };
    return builder;
  } },
}));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (key: string) => key }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'operator', branch_id: 'branch-a' } }) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => 'branch-a' }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ branches: [{ id: 'branch-a', name: 'A' }], selectedBranchIds: ['branch-a'], selectedBranchSet: new Set(['branch-a']) }) }));
vi.mock('@/lib/useHistoryAccess', () => ({ useHistoryAccess: () => ({ minIso: null }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mocks.show }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => false }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [{ id: 'branch-a', name: 'A' }] }) }));
vi.mock('@/hooks/useMovementActors', () => ({ useMovementActors: () => ({ column: (key: string, header: string) => ({ key, header, render: () => '-' }) }) }));
vi.mock('@/hooks/usePaginatedRows', () => ({ usePaginatedRows: () => ({
  rows: ['REQ-A', 'REQ-B'].map((request_number, i) => ({ id: i ? 'b' : 'a', request_number, branch_id: 'branch-a', status: 'draft', priority: 'normal', created_at: '2026-12-14T12:00:00Z' })),
  loading: false, error: null, refresh: () => {}, total: 2, hasMore: false, loadingMore: false,
}) }));
import { PurchaseRequestsPage } from '@/features/trade/pages/PurchaseRequestsPage';

const response = (name: string) => ({ data: [{ product: { name }, quantity: 2, estimated_cost: 10 }], error: null });
const open = async (name: string) => {
  fireEvent.click(await screen.findByRole('row', { name: new RegExp(name) }));
  return within(await screen.findByRole('dialog'));
};
const close = async () => {
  fireEvent.click(within(screen.getByTestId('modal-header')).getByRole('button'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
};

describe('purchase request detail read recovery', () => {
  beforeEach(() => { mocks.details.mockReset(); });

  it('never displays delayed request A lines in the new request B dialog', async () => {
    let finishA!: (value: unknown) => void;
    mocks.details.mockImplementationOnce(() => new Promise(resolve => { finishA = resolve; }));
    mocks.details.mockResolvedValueOnce(response('B item'));
    render(<MemoryRouter><PurchaseRequestsPage /></MemoryRouter>);
    await open('REQ-A');
    await waitFor(() => expect(mocks.details).toHaveBeenCalledWith('a'));
    await close();
    const dialog = await open('REQ-B');
    expect(await dialog.findByText('B item')).toBeVisible();
    await act(async () => finishA(response('Late A item')));
    expect(dialog.getByText('REQ-B')).toBeVisible();
    expect(dialog.queryByText('Late A item')).not.toBeInTheDocument();
    expect(dialog.getByText('B item')).toBeVisible();
  });

  it('opens a row with the labelled view button using only one detail read and distinguishes an empty response', async () => {
    mocks.details.mockResolvedValueOnce({ data: [], error: null });
    render(<MemoryRouter><PurchaseRequestsPage /></MemoryRouter>);
    const row = await screen.findByRole('row', { name: /REQ-A/ });
    fireEvent.click(within(row).getByRole('button', { name: 'View purchase request' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('noData')).toBeVisible();
    expect(dialog.getByText('REQ-A')).toBeVisible();
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
    expect(mocks.details.mock.calls.map(call => call[0])).toEqual(['a']);
  });

  it('clears previously displayed lines while loading and allows an explicit read retry after failure', async () => {
    let finishB!: (value: unknown) => void;
    mocks.details.mockResolvedValueOnce(response('A item'));
    mocks.details.mockImplementationOnce(() => new Promise(resolve => { finishB = resolve; }));
    mocks.details.mockResolvedValueOnce(response('B item'));
    render(<MemoryRouter><PurchaseRequestsPage /></MemoryRouter>);
    const first = await open('REQ-A');
    expect(await first.findByText('A item')).toBeVisible();
    await close();
    const second = await open('REQ-B');
    expect(second.queryByText('A item')).not.toBeInTheDocument();
    expect(second.getByRole('status')).toHaveTextContent('loading');
    await act(async () => finishB({ data: null, error: { message: 'synthetic failure' } }));
    expect(second.getByRole('alert')).toHaveTextContent('Could not load purchase request items');
    fireEvent.click(second.getByRole('button', { name: 'Try again' }));
    expect(await second.findByText('B item')).toBeVisible();
    expect(second.queryByRole('alert')).not.toBeInTheDocument();
    expect(mocks.details.mock.calls.map(call => call[0])).toEqual(['a', 'b', 'b']);
  });
});
