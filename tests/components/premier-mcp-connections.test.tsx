import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
const m=vi.hoisted(()=>({
  role:'cashier',rpc:vi.fn(),list:vi.fn(),revoke:vi.fn(),calls:[] as string[],
}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{role:m.role}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'ar'})}));
vi.mock('@/features/ai/AssistantProvidersPanel',()=>({AssistantProvidersPanel:()=> <div>Provider key vault</div>}));
vi.mock('@/features/ai/CompanyKnowledgePanel',()=>({CompanyKnowledgePanel:()=> <div>Company knowledge manager</div>}));
vi.mock('@/api',()=>({supabase:{rpc:m.rpc,auth:{oauth:{listGrants:m.list,revokeGrant:m.revoke}}}}));
import { AiConnectionsPage } from '@/features/ai/AiConnectionsPage';
const client='22222222-2222-4222-8222-222222222222';
beforeEach(()=>{
  m.role='cashier';m.calls.length=0;
  m.rpc.mockReset();m.list.mockReset();m.revoke.mockReset();
  m.rpc.mockImplementation(async (_name:string,args:{p_action:string})=>{
    m.calls.push(args.p_action);
    if(args.p_action==='list')return {data:{success:true,connections:[{client_id:client,enabled:true,created_at:'2026-12-21T12:00:00Z'}],activity:[]},error:null};
    return {data:{success:true},error:null};
  });
  m.list.mockResolvedValue({data:[{client:{id:client,name:'Test MCP'}}],error:null});
  m.revoke.mockImplementation(async()=>{m.calls.push('native-revoke');return {data:{},error:null};});
});
it('exposes the same endpoint to an ordinary account without presenting advanced administrator access',async()=>{
  render(<MemoryRouter><AiConnectionsPage/></MemoryRouter>);
  expect(await screen.findByText('Test MCP')).toBeInTheDocument();
  expect(screen.getByLabelText('MCP URL')).toHaveValue('https://premieros.pages.dev/api/mcp');
  expect(screen.queryByText(/ربط متقدم:/)).not.toBeInTheDocument();
  expect(screen.queryByText('Company knowledge manager')).not.toBeInTheDocument();
  expect(screen.queryByText('Provider key vault')).not.toBeInTheDocument();
});
it('disables Premier access before revoking the native OAuth grant',async()=>{
  m.role='super_admin';
  render(<MemoryRouter><AiConnectionsPage/></MemoryRouter>);
  expect(await screen.findByText('Test MCP')).toBeInTheDocument();
  expect(screen.getByText(/ربط متقدم:/)).toBeInTheDocument();
  expect(screen.getByText('Company knowledge manager')).toBeInTheDocument();
  expect(screen.getByText('Provider key vault')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'إلغاء الربط'}));
  await waitFor(()=>expect(m.revoke).toHaveBeenCalledWith({clientId:client}));
  expect(m.calls.indexOf('disable')).toBeLessThan(m.calls.indexOf('native-revoke'));
  expect(await screen.findByText('تم إلغاء الاتصال.')).toBeInTheDocument();
});
it('reports native revocation failure honestly while access remains disabled',async()=>{
  m.revoke.mockResolvedValue({data:null,error:{message:'unavailable'}});
  render(<MemoryRouter><AiConnectionsPage/></MemoryRouter>);
  await screen.findByText('Test MCP');
  fireEvent.click(screen.getByRole('button',{name:'إلغاء الربط'}));
  expect(await screen.findByText(/تم إيقاف الوصول إلى MCP. تعذر/)).toBeInTheDocument();
});
it('explains source-grounded guidance without claiming private document search or embedded chat',async()=>{
  render(<MemoryRouter><AiConnectionsPage/></MemoryRouter>);
  await screen.findByText('Test MCP');
  expect(screen.getByTestId('ai-grounded-guidance')).toHaveTextContent('مساعد بريمير المعتمد على المصادر');
  expect(screen.getByTestId('ai-grounded-guidance')).toHaveTextContent('ليس بحثًا في مستندات شركتك الخاصة');
});
