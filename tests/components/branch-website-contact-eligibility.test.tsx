import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { BranchWebsiteContactEditor } from '@/features/support/BranchWebsiteContactEditor';

const source = vi.hoisted(() => ({ editorOrigin: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'manager' }, loading: false }) }));
vi.mock('@/api/domains/branchWebsite', () => ({ branchWebsiteApi: source }));
vi.mock('@/features/qr/WebsiteTextSettings', () => ({ WebsiteTextSettings: () => <p>Text editor fixture</p> }));
vi.mock('@/features/qr/WebsitePhotosSettings', () => ({ WebsitePhotosSettings: () => <p>Photos editor fixture</p> }));
vi.mock('@/features/qr/WebsiteSocialSettings', () => ({ WebsiteSocialSettings: () => <p>Social editor fixture</p> }));
afterEach(() => { cleanup(); source.editorOrigin.mockReset(); });

const show = (branch: string) => render(<MemoryRouter initialEntries={[`/website-contact/${branch}`]}>
  <Routes><Route path="/website-contact/:branchId" element={<BranchWebsiteContactEditor />} /></Routes>
</MemoryRouter>);

it('hides all website tools on a direct link to a branch without an eligible site', async () => {
  source.editorOrigin.mockResolvedValue({ data: null, error: null });
  show('no-site');
  expect(screen.queryByText('Text editor fixture')).toBeNull();
  await screen.findByRole('alert');
  expect(screen.queryByText('Photos editor fixture')).toBeNull();
  expect(screen.queryByText('Social editor fixture')).toBeNull();
  expect(source.editorOrigin).toHaveBeenCalledWith({ p_branch: 'no-site' });
});

it('shows the existing tools for an authorized registered branch without relying on Bunker’s name or ID', async () => {
  source.editorOrigin.mockResolvedValue({ data: 'https://registered.example', error: null });
  show('registered-branch');
  await screen.findByText('Text editor fixture');
  expect(screen.getByText('Photos editor fixture')).toBeTruthy();
  expect(screen.getByText('Social editor fixture')).toBeTruthy();
});

it('fails closed when the publication lookup rejects', async () => {
  source.editorOrigin.mockRejectedValue(new Error('offline'));
  show('no-network');
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(screen.queryByText('Text editor fixture')).toBeNull();
});

it('does not show the previous website or accept a late eligibility response after switching branches', async () => {
  let finish!: (value: { data: string; error: null }) => void;
  source.editorOrigin.mockImplementation(({p_branch}) => p_branch === 'first'
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ data: null, error: null }));
  render(<MemoryRouter initialEntries={['/website-contact/first']}>
    <Link to="/website-contact/second">Switch branch fixture</Link>
    <Routes><Route path="/website-contact/:branchId" element={<BranchWebsiteContactEditor />} /></Routes>
  </MemoryRouter>);
  await act(async () => screen.getByRole('link', { name: 'Switch branch fixture' }).click());
  await screen.findByRole('alert');
  await act(async () => finish({ data: 'https://first.example', error: null }));
  expect(screen.queryByText('Text editor fixture')).toBeNull();
});
