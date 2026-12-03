import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemHealthPage } from '@/features/admin/pages/SystemHealthPage';

const fixture = vi.hoisted(() => ({
  ids: ['a', 'b'],
  health: vi.fn(),
  reconciliation: vi.fn(async (_params: { branch_ids?: string[] }) => []),
}));
vi.mock('@/api', () => ({
  admin: { getSystemHealthSnapshot: fixture.health },
  catalog: { listCanonicalItemReconciliation: fixture.reconciliation },
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'reviewer', role: 'branch_manager' } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/lib/branchScope', () => ({
  useBranchScope: () => ({
    selectedBranchIds: fixture.ids,
    scopeKey: fixture.ids.join(','),
    organizationBranches: [{ id: 'a', name: 'Branch A' }, { id: 'b', name: 'Branch B' }],
  }),
}));
vi.mock('@/core/offline/offlineStorage', () => ({ getAllOfflineSales: async () => [] }));
vi.mock('@/features/admin/pages/AdminDataManagementPanel', () => ({ AdminDataManagementPanel: () => null }));
vi.mock('@/features/admin/components/PosOperationalTrendPanel', () => ({ PosOperationalTrendPanel: () => null }));

describe('system health branch activity', () => {
  beforeEach(() => {
    fixture.ids = ['a', 'b'];
    fixture.health.mockReset();
    fixture.reconciliation.mockClear();
  });

  it('shares one read per selected branch and rejects a response for another branch', async () => {
    fixture.health.mockImplementation(async ({ p_branch_id }) => ({
      data: p_branch_id === 'a'
        ? { success: true, branch_id: 'a', open_orders: 47, latest_daily_close_at: '2026-11-01T20:00:00Z' }
        : { success: true, branch_id: 'wrong', open_orders: 999 },
    }));
    render(<SystemHealthPage />);
    expect(fixture.health).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check selected branches' }));
    const activity = within(screen.getByTestId('branch-health-pulse'));
    expect(await activity.findByText('47')).toBeVisible();
    expect(activity.getByText('Latest recorded day close')).toBeVisible();
    expect(activity.getByRole('alert')).toHaveTextContent('Could not load this branch');
    expect(activity.queryByText('999')).not.toBeInTheDocument();
    expect(fixture.health.mock.calls).toEqual([[{ p_branch_id: 'a' }], [{ p_branch_id: 'b' }]]);
  });

  it('clears branch data when the scope changes and never requests a global snapshot', async () => {
    fixture.health.mockResolvedValue({ data: { success: true, branch_id: 'a', open_orders: 47 } });
    fixture.ids = ['a'];
    const mounted = render(<SystemHealthPage />);
    await within(screen.getByTestId('branch-health-pulse')).findByText('47');
    fixture.ids = [];
    mounted.rerender(<SystemHealthPage />);
    await waitFor(() => expect(screen.getByText('Select a branch from the branch scope.')).toBeVisible());
    expect(screen.queryByText('47')).not.toBeInTheDocument();
    expect(fixture.health).toHaveBeenCalledExactlyOnceWith({ p_branch_id: 'a' });
  });
});
