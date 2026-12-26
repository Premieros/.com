import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { SettingsControlCenterPage } from '@/features/admin/pages/SettingsControlCenterPage';

const m = vi.hoisted(() => ({
  userId:'actor-a', canView:true, requests:[] as Array<{ branch:string; projection:string; resolve:(value:unknown)=>void }>,
  branches:[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}],
  branchMap:{a:{},b:{}}, show:vi.fn(),
}));
vi.mock('@/api',()=>({supabase:{
  from:(table:string)=>({select:(projection:string)=>({eq:(column:string,branch:string)=>({order:()=>{
    if(table!=='users'||column!=='branch_id')throw new Error('unexpected query');
    return new Promise(resolve=>m.requests.push({branch,projection,resolve}));
  }})})}),
}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.userId,branch_id:'a',role:'owner'}})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((permission:string)=>permission==='users.view'?m.canView:permission==='settings.manage')}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({t:(key:string)=>key,lang:'en',languageLocked:false})}));
vi.mock('@/context/ThemeContext',()=>({useTheme:()=>({theme:'light',uiTheme:'default',accent:'default'})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({settings:null,branchSettingsMap:m.branchMap,saveBranchSettings:vi.fn()})}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:m.branches})}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({actionBranchId:'a'})}));
vi.mock('@/core/modules/OrganizationModulesContext',()=>({useOrganizationModules:()=>({canAccessPath:()=>true})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/features/qr/useBranchWebsitePublication',()=>({useBranchWebsitePublication:()=>({origin:null})}));
vi.mock('@/features/qr/WebsitePhotosSettings',()=>({WebsitePhotosSettings:()=>null}));
vi.mock('@/features/qr/WebsiteTextSettings',()=>({WebsiteTextSettings:()=>null}));
vi.mock('@/features/qr/WebsiteSocialSettings',()=>({WebsiteSocialSettings:()=>null}));
vi.mock('@/features/qr/CustomerOrderSettings',()=>({CustomerOrderSettings:()=>null}));
vi.mock('@/features/pos/components/settings/ThermalPrintDesignPreview',()=>({ThermalPrintDesignPreview:()=>null}));
vi.mock('@/features/pos/components/settings/PrinterSettingsLauncher',()=>({PrinterSettingsLauncher:()=>null}));
vi.mock('@/features/pos/services/localPrintAgent',()=>({MAX_THERMAL_LOGO_LENGTH:1000,normalizeKitchenHeading:()=>'',safeThermalLogoSrc:()=>null}));
vi.mock('@/lib/themes',()=>({findUiTheme:()=>null,UI_THEMES:[]}));
vi.mock('@/lib/audit',()=>({logAudit:vi.fn()}));

const page=()=> <MemoryRouter><SettingsControlCenterPage/></MemoryRouter>;
const person=(name:string)=>({id:name,full_name:name,email:name+'@example.invalid',role:'fixture',is_active:true});
const enterStaff=()=>fireEvent.click(screen.getByRole('button',{name:'Branch Staff'}));
const finish=async(index:number,name:string)=>act(async()=>{m.requests[index].resolve({data:[person(name)],error:null});});
beforeEach(()=>{m.userId='actor-a';m.canView=true;m.requests=[];});
afterEach(()=>cleanup());

it('keeps permitted staff visible, removes both section and rows immediately on permission revoke, and rereads on grant',async()=>{
  const root=render(page()); enterStaff();
  expect(m.requests.map(r=>r.branch)).toEqual(['a']);
  expect(m.requests[0].projection).toBe('id, full_name, email, role, is_active');
  await finish(0,'staff-a');
  expect(screen.getByText('staff-a')).toBeInTheDocument();
  m.canView=false; root.rerender(page());
  expect(screen.queryByText('staff-a')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading',{name:'Branch Staff'})).not.toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Branch Staff'})).not.toBeInTheDocument();
  expect(m.requests).toHaveLength(1);
  m.canView=true; root.rerender(page());
  if(!screen.queryByRole('heading',{name:'Branch Staff'})) enterStaff();
  expect(m.requests).toHaveLength(2);
  expect(screen.queryByText('staff-a')).not.toBeInTheDocument();
  await finish(1,'fresh-a');expect(screen.getByText('fresh-a')).toBeInTheDocument();
});

it('does not publish a late response for a previously selected branch',async()=>{
  render(page());enterStaff();
  fireEvent.change(screen.getByRole('combobox',{name:'Settings branch'}),{target:{value:'b'}});
  expect(m.requests.map(r=>r.branch)).toEqual(['a','b']);
  await finish(1,'staff-b');
  await finish(0,'staff-a');
  expect(screen.getByText('staff-b')).toBeInTheDocument();
  expect(screen.queryByText('staff-a')).not.toBeInTheDocument();
});

it('invalidates in-flight staff results when identity changes on the same branch',async()=>{
  const root=render(page());enterStaff();
  m.userId='actor-b';root.rerender(page());
  expect(m.requests.map(r=>r.branch)).toEqual(['a','a']);
  await finish(0,'previous-actor-staff');
  expect(screen.queryByText('previous-actor-staff')).not.toBeInTheDocument();
  await finish(1,'current-actor-staff');
  expect(screen.getByText('current-actor-staff')).toBeInTheDocument();
});

it('fails closed on a staff read error without presenting old rows or claiming the branch is empty',async()=>{
  render(page());enterStaff();
  await finish(0,'staff-a');
  fireEvent.change(screen.getByRole('combobox',{name:'Settings branch'}),{target:{value:'b'}});
  expect(screen.queryByText('staff-a')).not.toBeInTheDocument();
  await act(async()=>{m.requests[1].resolve({data:null,error:{code:'42501',message:'denied'}});});
  expect(screen.getByRole('alert')).toHaveTextContent('Could not load branch staff');
  expect(screen.queryByText('No staff assigned')).not.toBeInTheDocument();
  expect(screen.queryByText('staff-a')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  expect(m.requests.map(r=>r.branch)).toEqual(['a','b','b']);
  await finish(2,'staff-b');
  expect(screen.getByText('staff-b')).toBeInTheDocument();
});

it('does not display an old staff response after permission is revoked during the request',async()=>{
  const root=render(page());enterStaff();
  m.canView=false;root.rerender(page());
  await finish(0,'retired-staff');
  expect(screen.queryByText('retired-staff')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading',{name:'Branch Staff'})).not.toBeInTheDocument();
  expect(m.requests).toHaveLength(1);
});
