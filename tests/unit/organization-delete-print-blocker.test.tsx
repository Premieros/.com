// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import type {ReactNode} from 'react';
const m=vi.hoisted(()=>({lang:'en' as 'en'|'ar',preview:vi.fn(),status:vi.fn(),queue:vi.fn(),show:vi.fn()}));
vi.mock('@/api',()=>({admin:{previewOrganizationDeletion:m.preview,organizationDeletionStatus:m.status,queueOrganizationDeletion:m.queue}}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:m.lang})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/components/Modal',()=>({Modal:({children}:{children:ReactNode})=><div>{children}</div>}));
import {OrganizationDeleteDialog} from '@/features/admin/components/OrganizationDeleteDialog';
afterEach(()=>{cleanup();vi.clearAllMocks();});
describe('organization deletion print dependency message',()=>{
 for(const lang of ['en','ar'] as const)it('explains blocker and prevents submission '+lang,async()=>{
  m.lang=lang;
  m.preview.mockResolvedValue({data:{success:true,eligible:false,blockers:['CROSS_ORGANIZATION_PRINT_REFERENCE']},error:null});
  m.status.mockResolvedValue({data:{success:true,status:'none'},error:null});
  render(<OrganizationDeleteDialog target={{organization_id:'fixture',organization_name:'Synthetic organization',is_active:true}} onClose={()=>{}} onDeleted={()=>{}}/>);
  await screen.findByText(lang==='ar'?/توجد تذكرة أو إعداد طابعة مرتبط بمؤسسة أخرى/:/A print ticket or printer setting refers to another organization/);
  const confirm=screen.getByTestId('organization-delete-confirm') as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  expect(screen.queryByTestId('organization-delete-confirm-phrase')).toBeNull();
  fireEvent.click(confirm);
  expect(m.queue).not.toHaveBeenCalled();
 });
});
