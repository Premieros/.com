import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({session:{access_token:'synthetic.token.value'}})}));
import {AssistantProvidersPanel} from '@/features/ai/AssistantProvidersPanel';
afterEach(()=>vi.unstubAllGlobals());
it('submits a password field only to the same-origin encrypted endpoint, clears it and never implies activation',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json({success:true,rows:[]})).mockResolvedValueOnce(Response.json({success:true,states:[]})).mockResolvedValueOnce(Response.json({success:true,version:1})).mockResolvedValueOnce(Response.json({success:true,rows:[{id:'a',provider:'openrouter',account_id:'acct',label:'Fixture key',model:'openrouter/free',priority:100,version:1}]})).mockResolvedValueOnce(Response.json({success:true,states:[]}));
  vi.stubGlobal('fetch',f);
  render(<AssistantProvidersPanel ar={false}/>);
  const newKey=screen.getByRole('button',{name:'New key'});
  await waitFor(()=>expect(newKey).toBeEnabled());fireEvent.click(newKey);
  fireEvent.change(screen.getByLabelText('Account label'),{target:{value:'acct'}});
  fireEvent.change(screen.getByLabelText('Key label'),{target:{value:'Fixture key'}});
  const input=screen.getByLabelText('API key');
  expect(input).toHaveAttribute('type','password');
  fireEvent.change(input,{target:{value:'synthetic-key-123'}});
  fireEvent.click(screen.getByRole('button',{name:'Save encrypted key'}));
  await screen.findByText('Fixture key');
  expect(screen.getByText('Awaiting verification')).toBeInTheDocument();
  expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
  expect(screen.queryByText('synthetic-key-123')).not.toBeInTheDocument();
  expect(f.mock.calls[2][0]).toBe('/api/assistant/providers');
  expect(JSON.parse(f.mock.calls[2][1].body)).toMatchObject({action:'save',args:{key:'synthetic-key-123',model:'openrouter/free'}});
});
it('allows verified free connection and deactivation without displaying provider secret',async()=>{
 let active=false;
 const row={id:'11111111-1111-4111-8111-111111111111',provider:'openrouter',account_id:'acct',label:'Free key',model:'openrouter/free',priority:100,version:1};
 const f=vi.fn(async (path:string,options:RequestInit)=>{
   const body=JSON.parse(String(options.body));
   if(path==='/api/assistant/providers')return Response.json({success:true,rows:[row]});
   if(body.action==='states')return Response.json({success:true,states:[{id:row.id,version:1,active}]});
   if(body.action==='verify'||body.action==='deactivate'){active=body.action==='verify';return Response.json({success:true,id:row.id,version:1,active});}
   throw Error();
 });
 vi.stubGlobal('fetch',f);
 render(<AssistantProvidersPanel ar={false}/>);
 await screen.findByText('Free key');
 fireEvent.click(screen.getByRole('button',{name:'Verify free connection'}));
 await screen.findByText('Active - free');
 expect(f.mock.calls.some(([path,options])=>path==='/api/assistant/provider-check'&&JSON.parse(String(options.body)).action==='verify')).toBe(true);
 fireEvent.click(screen.getByRole('button',{name:'Deactivate'}));
 await screen.findByText('Awaiting verification');
 expect(screen.queryByText('Active - free')).not.toBeInTheDocument();
 expect(f.mock.calls.some(([path,options])=>path==='/api/assistant/provider-check'&&JSON.parse(String(options.body)).action==='deactivate')).toBe(true);
});

it('explains a fixed verification failure and leaves the provider inactive',async()=>{
 const row={id:'11111111-1111-4111-8111-111111111111',provider:'openrouter',account_id:'acct',label:'Free key',model:'openrouter/free',priority:100,version:1};
 const f=vi.fn(async (path:string,options:RequestInit)=>{
   const body=JSON.parse(String(options.body));
   if(path==='/api/assistant/providers')return Response.json({success:true,rows:[row]});
   if(body.action==='states')return Response.json({success:true,states:[]});
   return Response.json({success:false,error:'FREE_ROUTE_UNAVAILABLE',detail:'KEY_BUDGET_UNVERIFIED',privateBody:'must not show'},{status:409});
 });
 vi.stubGlobal('fetch',f);render(<AssistantProvidersPanel ar={false}/>);
 await screen.findByText('Free key');fireEvent.click(screen.getByRole('button',{name:'Verify free connection'}));
 await screen.findByText('Zero key spending limit and remaining balance could not be verified. No model was requested.');
 expect(screen.getByText('Awaiting verification')).toBeInTheDocument();
 expect(screen.queryByText('must not show')).not.toBeInTheDocument();
});

it('labels NVIDIA as encrypted prototype only and never offers activation',async()=>{
 const row={id:'nvidia',provider:'nvidia',account_id:'acct',label:'Prototype',model:'nvidia/nemotron-3.5-decision-8b',priority:1,version:1};
 const f=vi.fn(async(path:string)=>path==='/api/assistant/providers'?
   Response.json({success:true,rows:[row]}):
   Response.json({success:true,states:[{id:row.id,version:1,active:true}]})); // malformed state must not show active
 vi.stubGlobal('fetch',f);render(<AssistantProvidersPanel ar={false}/>);
 await screen.findByText('Encrypted prototype storage only; inactive');
 expect(screen.queryByText('Active - free')).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Verify free connection'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'New key'}));
 fireEvent.change(screen.getByLabelText('Provider'),{target:{value:'nvidia'}});
 expect(screen.getByLabelText('Model')).toHaveValue('nvidia/nemotron-3-ultra-550b-a55b');
 expect(screen.getByText(/Encrypted storage only; no activation or data transfer/)).toBeInTheDocument();
});
