import { afterEach,expect,it,vi } from 'vitest';
import { logAudit } from '@/lib/audit';
const m=vi.hoisted(()=>({getSession:vi.fn(),insert:vi.fn()}));
vi.mock('@/lib/supabase',()=>({supabase:{auth:{getSession:m.getSession},from:()=>({insert:m.insert})}}));
afterEach(()=>vi.clearAllMocks());
it('does not attribute a pending audit to the next signed-in actor',async()=>{m.getSession.mockResolvedValue({data:{session:{user:{id:'new',email:'new@example.invalid'}}}});await logAudit('create','treasury_transactions',undefined,{}, {actorId:'old',isCurrent:()=>true});expect(m.insert).not.toHaveBeenCalled();});
it('checks workspace again after awaiting session and does not insert retired audit',async()=>{let current=true;let resolve!:(v:unknown)=>void;m.getSession.mockReturnValue(new Promise(r=>{resolve=r;}));const pending=logAudit('create','treasury_transactions',undefined,{}, {actorId:'old',isCurrent:()=>current});current=false;resolve({data:{session:{user:{id:'old'}}}});await pending;expect(m.insert).not.toHaveBeenCalled();});
it('retains original and scoped audit behavior for matching actor',async()=>{m.getSession.mockResolvedValue({data:{session:{user:{id:'old',email:'old@example.invalid'}}}});await logAudit('update','entity','id');await logAudit('create','treasury_transactions',undefined,{}, {actorId:'old',isCurrent:()=>true});expect(m.insert).toHaveBeenCalledTimes(2);expect(m.insert).toHaveBeenLastCalledWith(expect.objectContaining({user_id:'old',action:'create',entity:'treasury_transactions'}));});
