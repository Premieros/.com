import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { KitchenStationsPage } from '@/features/catalog/pages/KitchenStationsPage';

const m = vi.hoisted(() => ({
  list: vi.fn(), context: vi.fn(), save: vi.fn(), show: vi.fn(),
  branches: [{ id: 'b', name: 'Branch' }], can: () => true,
}));
vi.mock('@/api/domains/catalog', () => ({ catalog: {
  getKitchenStationAssignments: m.list, getKitchenStationEditorContext: m.context,
  saveKitchenStationAssignments: m.save,
} }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: m.show }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => m.can }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => 'b' }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: m.branches, selectedBranchIds: ['b'], selectedBranchSet: new Set(['b']) }) }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ branches: m.branches, selectedBranchIds: ['b'], selectedBranchSet: new Set(['b']) }) }));

describe('branch kitchen assignment eligibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.list.mockResolvedValue({ data: { success: true, stations: [{
      id: 'station', branch_id: 'b', code: 'kitchen', name_ar: 'مطبخ', name_en: 'Kitchen',
      is_active: true, user_ids: ['u', 'outside'], category_ids: ['c', 'removed'],
    }] }, error: null });
    m.context.mockResolvedValue({ data: {
      success: true, branch: { id: 'b', name: 'Branch' },
      users: [{ id: 'u', email: 'cook@example.test', full_name: 'Cook', role: 'kitchen' }],
      categories: [{ id: 'c', name: 'Meals', name_en: 'Meals' }],
    }, error: null });
    m.save.mockResolvedValue({ data: { success: true }, error: null });
  });

  async function open() {
    render(<KitchenStationsPage />);
    fireEvent.click((await screen.findAllByTitle('Assign users and categories for selected branch'))[0]);
    return within(await screen.findByRole('dialog', { name: 'Station Assignments: Kitchen' }));
  }

  it('keeps eligible assignments checked and saves only IDs from this branch’s editor', async () => {
    const dialog = await open();
    expect(dialog.getAllByRole('checkbox')).toHaveLength(2);
    expect(dialog.getAllByRole('checkbox').every((item) => (item as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Save Assignments' }));
    await waitFor(() => expect(m.save).toHaveBeenCalledExactlyOnceWith({
      p_branch_id: 'b', p_station_id: 'station', p_user_ids: ['u'], p_category_ids: ['c'],
    }));
  });

  it('keeps the editor open and explains a server-side eligibility change', async () => {
    m.save.mockResolvedValue({ data: { success: false, error: 'USER_BRANCH_MISMATCH' }, error: null });
    const dialog = await open();
    fireEvent.click(dialog.getByRole('button', { name: 'Save Assignments' }));
    await waitFor(() => expect(m.show).toHaveBeenCalledWith(expect.stringContaining('Reopen assignments'), 'warning'));
    expect(dialog.getByRole('button', { name: 'Save Assignments' })).toBeTruthy();
  });
});
