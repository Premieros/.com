import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProductDetailOptionGroups } from '@/features/catalog/components/ProductDetailOptionGroups';

const f = vi.hoisted(() => ({
  allowed: true,
  scope: { actionBranchId: 'branch-a', loading: false },
  list: vi.fn(), mutate: vi.fn(),
}));
vi.mock('@/api', () => ({ catalog: { listModifierGroupsAdmin: f.list, setModifierGroupProductLink: f.mutate } }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (permission: string) => permission === 'products.modifiers.manage' && f.allowed }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => f.scope }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));

afterEach(() => {
  cleanup();
  f.allowed = true;
  f.scope = { actionBranchId: 'branch-a', loading: false };
  vi.resetAllMocks();
});

const widget = (branch = 'branch-a', product = 'product-a') =>
  <ProductDetailOptionGroups branchId={branch} productId={product} />;

it('links and unlinks only the chosen product and group, without sending group data', async () => {
  f.list.mockResolvedValue({ data: { success: true, branch_id: 'branch-a', groups: [
    { id: 'group-1', name: 'Sauces', product_ids: ['other-product'] },
  ] }, error: null });
  f.mutate.mockResolvedValueOnce({ data: { success: true, linked: true }, error: null })
    .mockResolvedValueOnce({ data: { success: true, linked: false }, error: null });
  render(widget());
  fireEvent.click(await screen.findByRole('button', { name: 'Link Sauces' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Unlink Sauces' }));
  await screen.findByRole('button', { name: 'Link Sauces' });
  expect(f.mutate.mock.calls).toEqual([true, false].map(p_linked => [{
    p_branch_id: 'branch-a', p_product_id: 'product-a', p_group_id: 'group-1', p_linked,
  }]));
});

it('does not load for a different active branch or for an unauthorized actor', () => {
  const view = render(widget('branch-b'));
  expect(f.list).not.toHaveBeenCalled();
  expect(screen.queryByText('Sale option groups')).toBeNull();
  f.allowed = false;
  view.rerender(widget());
  expect(f.list).not.toHaveBeenCalled();
});

it('requires the expected branch in the response and ignores a late load after a branch switch', async () => {
  let finish!: (value: unknown) => void;
  f.list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  f.list.mockResolvedValueOnce({ data: { success: true, branch_id: 'unexpected', groups: [] }, error: null });
  const view = render(widget());
  f.scope = { actionBranchId: 'branch-b', loading: false };
  view.rerender(widget('branch-b', 'product-b'));
  await screen.findByRole('alert');
  await act(async () => finish({ data: { success: true, branch_id: 'branch-a', groups:
    [{ id: 'old-group', name: 'Previous group', product_ids: [] }] }, error: null }));
  expect(screen.queryByText('Previous group')).toBeNull();
  expect(f.mutate).not.toHaveBeenCalled();
});

it('keeps the prior link state if the server rejects an open-order change', async () => {
  f.list.mockResolvedValue({ data: { success: true, branch_id: 'branch-a', groups: [
    { id: 'group-1', name: 'Sauces', product_ids: ['product-a'] },
  ] }, error: null });
  f.mutate.mockResolvedValue({ data: { success: false, error: 'MODIFIER_GROUP_HAS_OPEN_ORDERS' }, error: null });
  render(widget());
  fireEvent.click(await screen.findByRole('button', { name: 'Unlink Sauces' }));
  expect((await screen.findByRole('alert')).textContent).toContain('open or held order');
  expect(screen.getByRole('button', { name: 'Unlink Sauces' })).toBeTruthy();
});
