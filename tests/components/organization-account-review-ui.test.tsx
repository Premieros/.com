import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { OrgAccountSyncCandidate, OrgAccountSyncWorkbench } from '@/api/domains/accounting';

const mocks = vi.hoisted(() => ({ load: vi.fn(), request: vi.fn(), decide: vi.fn(), lang: 'ar' }));
vi.mock('@/api/domains/accounting', () => ({ accounting: { getOrganizationAccountSyncWorkbench: mocks.load, requestOrganizationAccountSync: mocks.request, decideOrganizationAccountSync: mocks.decide } }));
vi.mock('@/context/LanguageContext', () => ({useLanguage: () => ({lang:mocks.lang})}));
vi.mock('@/context/AuthContext', () => ({useAuth: () => ({user:{id:'synthetic-user'}})}));
vi.mock('@/lib/permissions', () => ({useCan: () => () => true}));
vi.mock('@/components/Toast', () => ({useToast: () => ({show:vi.fn()})}));
import { OrganizationAccountSyncWorkbench } from '@/features/accounting/pages/OrganizationAccountSyncWorkbench';

const candidate = (n: number, org='org-a'): OrgAccountSyncCandidate => ({
  branch_account_id:`${org}-account-${n}`, branch_id:`${org}-branch`, branch_name:org==='org-a'?'فرع أ':'فرع ب',
  organization_id:org, organization_name:org==='org-a'?'مؤسسة أ':'مؤسسة ب', code:String(1000+n),
  mapping_status:'UNMAPPED_BRANCH_ACCOUNT',plan_status:'READY',operation:'LINK_NEW',
  source:{code:String(1000+n),name:`حساب ${n}`,name_en:`Account ${n}`,account_type:'asset',is_system:true,is_active:true},master:null,
});
const result = (candidates: OrgAccountSyncCandidate[]): {data:OrgAccountSyncWorkbench,error:null} => ({data:{success:true,organizations:[{id:'org-a',name:'مؤسسة أ'},{id:'org-b',name:'مؤسسة ب'}],candidates,requests:[],can_review:true,shadow_only:true},error:null});

beforeEach(()=>{mocks.load.mockReset();mocks.request.mockReset();mocks.decide.mockReset();mocks.lang='ar';});

describe('Organization account review clarity and scope',()=>{
  it('defaults to the active organization, localizes codes, paginates and searches without writing',async()=>{
    mocks.load.mockResolvedValue(result(Array.from({length:23},(_,i)=>candidate(i+1))));
    render(<OrganizationAccountSyncWorkbench initialOrganizationId="org-a"/>);
    await waitFor(()=>expect(mocks.load).toHaveBeenCalledWith({p_organization_id:'org-a',p_limit:100}));
    await screen.findByText('23 جاهز للتقديم ضمن النتائج المحمّلة');
    expect(screen.getByLabelText('المؤسسة')).toHaveValue('org-a');
    expect(screen.getAllByText('غير مربوط بدليل المؤسسة')).toHaveLength(20);
    expect(screen.queryByText('UNMAPPED_BRANCH_ACCOUNT')).not.toBeInTheDocument();
    expect(screen.queryByText('READY')).not.toBeInTheDocument();
    expect(screen.getByTestId('coa-candidate-pagination')).toHaveTextContent('صفحة 1 من 2');
    fireEvent.click(within(screen.getByTestId('coa-candidate-pagination')).getByRole('button',{name:'التالي'}));
    expect(screen.getAllByText('جاهز للتقديم للموافقة')).toHaveLength(3);
    fireEvent.change(screen.getByRole('searchbox',{name:'بحث في الحسابات'}),{target:{value:'1023'}});
    expect(screen.getAllByText('غير مربوط بدليل المؤسسة')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'عرض الفروق'}));
    expect(screen.getByRole('button',{name:'إرسال للموافقة'})).toBeDisabled();
    expect(screen.getByTestId('coa-candidate-detail')).toHaveTextContent('الحساب موجود في الفرع');
    expect(screen.getByTestId('organization-account-compare').querySelector('.text-ui-danger')).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.decide).not.toHaveBeenCalled();
  });
  it('ignores a slow response after switching organization and does not show old rows',async()=>{
    let resolveA!: (value:ReturnType<typeof result>)=>void;
    mocks.load.mockImplementation(({p_organization_id}:{p_organization_id:string|null})=>p_organization_id==='org-a' ? new Promise(resolve=>{resolveA=resolve;}) : Promise.resolve(result([candidate(2,'org-b')])));
    render(<OrganizationAccountSyncWorkbench initialOrganizationId="org-a"/>);
    await waitFor(()=>expect(mocks.load).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('المؤسسة'),{target:{value:''}});
    await screen.findByText('فرع ب');
    fireEvent.change(screen.getByLabelText('المؤسسة'),{target:{value:'org-b'}});
    await waitFor(()=>expect(mocks.load).toHaveBeenLastCalledWith({p_organization_id:'org-b',p_limit:100}));
    await act(async()=>resolveA(result([candidate(1)])));
    expect(screen.queryByText('فرع أ')).not.toBeInTheDocument();
    expect(screen.getByText('فرع ب')).toBeInTheDocument();
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('keeps a denied organization distinct from an empty result and permits an authorized choice',async()=>{
    mocks.load.mockImplementation(({p_organization_id}:{p_organization_id:string|null})=>Promise.resolve(p_organization_id==='org-a'?{data:{success:false,error:'ORGANIZATION_ACCESS_REQUIRED'},error:null}:result([])));
    render(<OrganizationAccountSyncWorkbench initialOrganizationId="org-a"/>);
    expect(await screen.findByRole('alert')).toHaveTextContent('ليس لديك صلاحية مراجعة جميع فروع المؤسسة');
    expect(screen.queryByTestId('coa-no-candidates')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('المؤسسة'),{target:{value:''}});
    expect(await screen.findByTestId('coa-no-candidates')).toBeInTheDocument();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
