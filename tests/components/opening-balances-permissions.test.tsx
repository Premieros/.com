import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { OpeningBalancesPage } from '@/features/accounting/pages/OpeningBalancesPage';

const m = vi.hoisted(() => ({
  actor: 'a', branch: 'branch-a', rights: new Set<string>(), preview: vi.fn(), post: vi.fn(), toast: vi.fn(),
  branches: [{ id: 'branch-a', name: 'Branch A' }, { id: 'branch-b', name: 'Branch B' }],
}));
vi.mock('@/api', () => ({ accounting: { previewOpeningBalances: m.preview, seedOpeningBalances: m.post } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: m.actor }, session: { user: { id: m.actor } } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (k: string) => k }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: m.toast }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (p: string) => m.rights.has(p) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => m.branch }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: m.branches, loading: false }) }));
vi.mock('@/core/modules/OrganizationModulesContext', () => ({ useOrganizationModules: () => ({ canAccessModule: () => true, canAccessPath: () => true }) }));
const view = 'accounting.opening_balances.view', post = 'accounting.opening_balances.post';
const payload = (branch = m.branch, total = 99) => ({ data: { success: true, branch_id: branch, finished: 84, raw: 15, total, has_opening: false, can_post: true }, error: null });
const page = () => <MemoryRouter><OpeningBalancesPage /></MemoryRouter>;
beforeEach(() => { vi.clearAllMocks(); m.actor='a'; m.branch='branch-a'; m.rights=new Set(); m.preview.mockResolvedValue(payload()); m.post.mockResolvedValue({ data: { success: true }, error: null }); });
afterEach(cleanup);

it('does not load or render opening balances with broad accounting permissions alone', async () => {
  m.rights=new Set(['accounts.view','accounts.manage']);
  render(page());
  await act(async () => {});
  expect(m.preview).not.toHaveBeenCalled();
  expect(screen.queryByTestId('opening-balances-values')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name:'Post Opening Balances' })).not.toBeInTheDocument();
});

it('allows independent view without posting or links to unauthorized financial screens', async () => {
  m.rights.add(view);
  render(page());
  expect(await screen.findByTestId('opening-balances-values')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Post Opening Balances'})).not.toBeInTheDocument();
  expect(screen.queryByRole('link',{name:'Chart of Accounts'})).not.toBeInTheDocument();
  expect(screen.queryByRole('link',{name:'Journal'})).not.toBeInTheDocument();
  expect(m.post).not.toHaveBeenCalled();
});

it('requires confirmation and sends one post request to the authorized branch',async()=>{
  m.rights=new Set([view,post]);
  render(page());
  const button=await screen.findByRole('button',{name:'Post Opening Balances'});
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  let finish:(value:unknown)=>void=()=>{};
  m.post.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  fireEvent.click(button);fireEvent.click(button);
  expect(m.post).toHaveBeenCalledExactlyOnceWith({p_branch_id:'branch-a'});
  await act(async()=>{finish({data:{success:true},error:null});});
  await waitFor(()=>expect(m.toast).toHaveBeenCalledWith('The branch opening inventory journal was posted.','success'));
});

it('retires old preview responses on branch/actor changes and permission withdrawal',async()=>{
  m.rights.add(view);
  let finish:(value:unknown)=>void=()=>{};
  m.preview.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  const root=render(page());
  await waitFor(()=>expect(m.preview).toHaveBeenCalledTimes(1));
  m.actor='b';m.branch='branch-b';m.preview.mockResolvedValue(payload('branch-b',20));root.rerender(page());
  await screen.findByTestId('opening-balances-values');
  expect(screen.getByText('Branch B')).toBeInTheDocument();
  const currentText = screen.getByTestId('opening-balances-values').textContent;
  await act(async()=>{finish(payload('branch-a',99));});
  expect(screen.getByTestId('opening-balances-values').textContent).toBe(currentText);
  m.rights.clear();root.rerender(page());
  expect(screen.queryByTestId('opening-balances-values')).not.toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Post Opening Balances'})).not.toBeInTheDocument();
});
