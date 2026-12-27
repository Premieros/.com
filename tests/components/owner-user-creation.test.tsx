import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { UsersPage } from '@/features/admin/pages/UsersPage';

const m = vi.hoisted(() => ({
  create: vi.fn(), access: vi.fn(), audit: vi.fn(), toast: vi.fn(), refresh: vi.fn(),
  rows: [] as Record<string, unknown>[], update: vi.fn(), eq: vi.fn(), is: vi.fn(), select: vi.fn(), password: vi.fn(),
  catalogAvailable:true,rolesLoading:false,permissions: new Set(['users.create','users.view','users.branches.manage','pos.view']),
}));
vi.mock('@/api', () => ({supabase:{rpc:m.access,from:()=>({update:m.update})},admin: {createUser:m.create,updateUserPassword:m.password}}));
vi.mock('@/lib/branchScope', () => ({ useBranchScope:()=>({actionBranchId:'a',branches:[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}],selectedBranchIds:['a'],selectedBranchSet:new Set(['a'])}) }));
vi.mock('@/components/design/renderPremierDesktopTable', () => ({renderPremierDesktopTable:()=>null}));
vi.mock('@/lib/audit', () => ({logAudit:m.audit}));
vi.mock('@/lib/permissions', () => ({ ROLE_META:{},useCan:()=> (key:string)=>m.permissions.has(key) }));
vi.mock('@/context/AuthContext', () => ({useAuth:()=>({session:{user:{id:'owner'}},user:{id:'owner',role:'owner',branch_id:'a'}})}));
vi.mock('@/context/LanguageContext', () => ({useLanguage:()=>({lang:'en',t:(key:string)=>key})}));
vi.mock('@/context/RolesContext', () => ({useRoles:()=>({loading:m.rolesLoading,catalogAvailable:m.catalogAvailable,roleMeta:{},rolesList:[
  {role:'cashier',scope:'global',is_active:true,permissions:['pos.view']},
  {role:'cap_a',scope:'branch',branch_id:'a',is_active:true,permissions:['pos.view']},
  {role:'cap_b',scope:'branch',branch_id:'b',is_active:true,permissions:['pos.view']},
  {role:'super_admin',scope:'global',is_active:true,permissions:[]},
  {role:'unowned',scope:'global',is_active:true,permissions:['accounts.manage']},
]})}));
vi.mock('@/components/Toast', () => ({useToast:()=>({show:m.toast})}));
vi.mock('@/hooks/useBranches', () => ({useBranches:()=>({loading:false,branches:[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}]})}));
vi.mock('@/hooks/usePaginatedRows', () => ({usePaginatedRows:()=>({rows:m.rows,loading:false,total:m.rows.length,hasMore:false,loadingMore:false,loadMore:vi.fn(),refresh:m.refresh})}));
beforeEach(()=>{vi.clearAllMocks();m.rows=[];m.catalogAvailable=true;m.rolesLoading=false;m.permissions=new Set(['users.create','users.view','users.branches.manage','pos.view']);m.update.mockReturnValue({eq:m.eq,is:m.is,select:m.select});m.eq.mockReturnValue({eq:m.eq,is:m.is,select:m.select});m.is.mockReturnValue({eq:m.eq,is:m.is,select:m.select});m.select.mockResolvedValue({data:[],error:null});m.password.mockResolvedValue({data:{success:true},error:null});m.create.mockResolvedValue({data:{success:true,user_id:'new-user'},error:null});m.access.mockResolvedValue({success:true});m.audit.mockResolvedValue(undefined);m.refresh.mockResolvedValue(undefined);});
afterEach(cleanup);

it('selects roles for precisely the target branch, preserves the form, and submits once as an owner', async()=>{
  render(<MemoryRouter><UsersPage/></MemoryRouter>);
  fireEvent.click(screen.getByTestId('users-add'));
  const modal = within(screen.getByRole('dialog',{name:'addUser'}));
  const roles = modal.getByLabelText('role');
  expect(modal.getByRole('option',{name:'cap_a'})).toBeInTheDocument();
  expect(modal.queryByRole('option',{name:'cap_b'})).not.toBeInTheDocument();
  expect(modal.queryByRole('option',{name:'super_admin'})).not.toBeInTheDocument();
  expect(modal.queryByRole('option',{name:'unowned'})).not.toBeInTheDocument();
  fireEvent.change(roles,{target:{value:'cap_a'}});
  fireEvent.change(modal.getByLabelText(/^fullName\s*\*?$/),{target:{value:'CI user'}});
  fireEvent.change(modal.getByLabelText(/^username\s*\*?$/),{target:{value:'ci-user'}});
  fireEvent.change(modal.getByLabelText(/^email\s*\*?$/),{target:{value:'ci-user@example.invalid'}});
  fireEvent.change(modal.getByLabelText(/^pin\s*\*?$/),{target:{value:'1234'}});
  fireEvent.change(modal.getByLabelText('branch'),{target:{value:'b'}});
  expect(roles).toHaveValue('');
  expect(modal.getByRole('option',{name:'cap_b'})).toBeInTheDocument();
  expect(modal.queryByRole('option',{name:'cap_a'})).not.toBeInTheDocument();
  expect(modal.getByLabelText(/^fullName\s*\*?$/)).toHaveValue('CI user');
  const save=modal.getByRole('button',{name:'save'});
  expect(save).toBeDisabled();
  fireEvent.change(roles,{target:{value:'cap_b'}});
  let finish:(value:unknown)=>void=()=>{};
  m.create.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  fireEvent.click(save);
  fireEvent.click(save);
  expect(save).toBeDisabled();
  expect(m.create).toHaveBeenCalledExactlyOnceWith({
    p_email:'ci-user@example.invalid',p_password:'1234',p_full_name:'CI user',
    p_role:'cap_b',p_branch_id:'b',p_is_active:true,p_username:'ci-user',
  });
  finish({data:{success:true,user_id:'new-user'},error:null});
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'addUser'})).not.toBeInTheDocument());
  await waitFor(()=>expect(m.audit).toHaveBeenCalledWith('create','users','new-user',{email:'ci-user@example.invalid',branch_ids:['b']}));
  expect(m.access).not.toHaveBeenCalled(); // primary grant is created in the native RPC
});

const fixture = { id:'staff', email:'staff@example.invalid', full_name:'Original', username:'staff', role:'cap_a', branch_id:'a', is_active:true, created_at:'2026-12-26T00:00:00Z' };

it('edits only a permitted role in the selected branch, validates PIN before writing and requires a confirmed row', async()=>{
  m.permissions.add('users.manage');
  m.rows=[fixture];
  m.access.mockResolvedValueOnce({data:[{branch_id:'a'},{branch_id:'a'}],error:null});
  render(<MemoryRouter><UsersPage/></MemoryRouter>);
  fireEvent.click(screen.getAllByTitle('edit')[0]);
  const modal=within(screen.getByRole('dialog',{name:'edit'}));
  await waitFor(()=>expect(modal.getByRole('button',{name:'save'})).toBeEnabled());
  expect(modal.getByRole('option',{name:'cap_a'})).toBeInTheDocument();
  expect(modal.queryByRole('option',{name:'cap_b'})).not.toBeInTheDocument();
  expect(modal.queryByRole('option',{name:'unowned'})).not.toBeInTheDocument();
  fireEvent.change(modal.getByLabelText('fullName'),{target:{value:'Updated'}});
  fireEvent.change(modal.getByLabelText('branch'),{target:{value:'b'}});
  expect(modal.getByLabelText('role')).toHaveValue('');
  expect(modal.queryByRole('option',{name:'cap_a'})).not.toBeInTheDocument();
  expect(modal.getByRole('option',{name:'cap_b'})).toBeInTheDocument();
  fireEvent.change(modal.getByLabelText('role'),{target:{value:'cap_b'}});
  expect(modal.getByLabelText('fullName')).toHaveValue('Updated');
  fireEvent.change(modal.getByLabelText('pinChangeHint'),{target:{value:'12'}});
  fireEvent.click(modal.getByRole('button',{name:'save'}));
  expect(m.update).not.toHaveBeenCalled();
  fireEvent.change(modal.getByLabelText('pinChangeHint'),{target:{value:''}});
  let finish:(value:unknown)=>void=()=>{};
  m.select.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  const save=modal.getByRole('button',{name:'save'});
  fireEvent.click(save);fireEvent.click(save);
  expect(m.update).toHaveBeenCalledTimes(1);
  expect(save).toBeDisabled();
  finish({data:[],error:null}); // RLS zero-row result is not success.
  await waitFor(()=>expect(m.toast).toHaveBeenCalledWith(expect.stringContaining('not confirmed'),'error'));
  expect(screen.getByRole('dialog',{name:'edit'})).toBeInTheDocument();
  expect(modal.getByLabelText('fullName')).toHaveValue('Updated');
  expect(m.access).toHaveBeenCalledTimes(1); // read only; no grant write
  expect(m.audit).not.toHaveBeenCalled();
});

it('does not overwrite unchanged explicit grants when updating a user profile',async()=>{
  m.permissions.add('users.manage');
  m.rows=[fixture];
  m.access.mockResolvedValueOnce({data:[{branch_id:'a'},{branch_id:'b'}],error:null});
  const confirmed={...fixture,full_name:'Updated'};
  m.select.mockResolvedValueOnce({data:[confirmed],error:null});
  render(<MemoryRouter><UsersPage/></MemoryRouter>);
  fireEvent.click(screen.getAllByTitle('edit')[0]);
  const modal=within(screen.getByRole('dialog',{name:'edit'}));
  await waitFor(()=>expect(modal.getByRole('button',{name:'save'})).toBeEnabled());
  fireEvent.change(modal.getByLabelText('fullName'),{target:{value:'Updated'}});
  fireEvent.click(modal.getByRole('button',{name:'save'}));
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'edit'})).not.toBeInTheDocument());
  expect(m.access).toHaveBeenCalledExactlyOnceWith('get_user_branch_access',{p_user_id:'staff'});
  expect(m.audit).toHaveBeenCalledWith('update','users','staff',expect.objectContaining({profile_updated:true,branch_access_updated:false,password_changed:false}));
  expect(m.toast).toHaveBeenCalledWith('saveSuccess','success');
});

it('keeps profile edits available after a branch-read failure without granting or revoking anything',async()=>{
  m.permissions.add('users.manage');
  m.rows=[fixture];
  m.access.mockResolvedValueOnce({data:null,error:{message:'read failed'}});
  m.select.mockResolvedValueOnce({data:[{...fixture,full_name:'Updated'}],error:null});
  render(<MemoryRouter><UsersPage/></MemoryRouter>);
  fireEvent.click(screen.getAllByTitle('edit')[0]);
  const modal=within(screen.getByRole('dialog',{name:'edit'}));
  await waitFor(()=>expect(modal.getByText('Branch access unavailable.')).toBeInTheDocument());
  fireEvent.change(modal.getByLabelText('fullName'),{target:{value:'Updated'}});
  fireEvent.click(modal.getByRole('button',{name:'save'}));
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'edit'})).not.toBeInTheDocument());
  expect(m.access).toHaveBeenCalledExactlyOnceWith('get_user_branch_access',{p_user_id:'staff'});
  expect(m.toast).toHaveBeenCalledWith('saveSuccess','success');
});

it('does not send a selected role or primary branch change if the role catalog becomes unavailable before save',async()=>{
  m.permissions.add('users.manage');m.rows=[fixture];m.access.mockResolvedValueOnce({data:[{branch_id:'a'}],error:null});
  const form=()=> <MemoryRouter><UsersPage/></MemoryRouter>;
  const root=render(form());fireEvent.click(screen.getAllByTitle('edit')[0]);
  const modal=within(screen.getByRole('dialog',{name:'edit'}));
  await waitFor(()=>expect(modal.getByRole('button',{name:'save'})).toBeEnabled());
  fireEvent.change(modal.getByLabelText('branch'),{target:{value:'b'}});
  fireEvent.change(modal.getByLabelText('role'),{target:{value:'cap_b'}});
  m.catalogAvailable=false;root.rerender(form());
  expect(modal.getByLabelText('role')).toBeDisabled();expect(modal.getByLabelText('branch')).toBeDisabled();
  fireEvent.click(modal.getByRole('button',{name:'save'}));
  expect(m.update).not.toHaveBeenCalled();expect(m.audit).not.toHaveBeenCalled();
  expect(m.access).toHaveBeenCalledExactlyOnceWith('get_user_branch_access',{p_user_id:'staff'});
  expect(m.toast).toHaveBeenCalledWith(expect.stringContaining('Role catalog unavailable'),'error');
});
it('does not submit a complete create draft after role catalog verification is lost',()=>{
  const form=()=> <MemoryRouter><UsersPage/></MemoryRouter>;
  const root=render(form());fireEvent.click(screen.getByTestId('users-add'));
  const modal=within(screen.getByRole('dialog',{name:'addUser'}));
  fireEvent.change(modal.getByLabelText(/^fullName\s*\*?$/),{target:{value:'CI user'}});
  fireEvent.change(modal.getByLabelText(/^username\s*\*?$/),{target:{value:'ci-user'}});
  fireEvent.change(modal.getByLabelText(/^email\s*\*?$/),{target:{value:'ci-user@example.invalid'}});
  fireEvent.change(modal.getByLabelText(/^pin\s*\*?$/),{target:{value:'1234'}});
  expect(modal.getByRole('button',{name:'save'})).toBeEnabled();
  m.rolesLoading=true;root.rerender(form());
  expect(modal.getByRole('button',{name:'save'})).toBeDisabled();
  fireEvent.click(modal.getByRole('button',{name:'save'}));expect(m.create).not.toHaveBeenCalled();
});

it('preserves a permitted name-only edit with unchanged role and primary branch if catalog is unavailable',async()=>{
  m.permissions.add('users.manage');m.rows=[fixture];m.access.mockResolvedValueOnce({data:[{branch_id:'a'},{branch_id:'b'}],error:null});
  m.select.mockResolvedValueOnce({data:[{...fixture,full_name:'Updated'}],error:null});
  const form=()=> <MemoryRouter><UsersPage/></MemoryRouter>;
  const root=render(form());fireEvent.click(screen.getAllByTitle('edit')[0]);
  const modal=within(screen.getByRole('dialog',{name:'edit'}));
  await waitFor(()=>expect(modal.getByRole('button',{name:'save'})).toBeEnabled());
  m.catalogAvailable=false;root.rerender(form());fireEvent.change(modal.getByLabelText('fullName'),{target:{value:'Updated'}});
  fireEvent.click(modal.getByRole('button',{name:'save'}));
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'edit'})).not.toBeInTheDocument());
  expect(m.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({full_name:'Updated',role:'cap_a',branch_id:'a'}));
  expect(m.access).toHaveBeenCalledExactlyOnceWith('get_user_branch_access',{p_user_id:'staff'});
  expect(m.toast).toHaveBeenCalledWith('saveSuccess','success');
});
