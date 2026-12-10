import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=url==='postgresql://postgres:postgres@localhost:5432/postgres' && process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true';
(disposable?describe:describe.skip)('ERP-008 agent readiness authorization (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('returns only authorized branch aggregates, with immutable read-only flags and no side effects',async()=>{
  const [orgA,orgB,branchA,branchB,owner,cashier,admin]=Array.from({length:7},()=>randomUUID());
  const tag=randomUUID().slice(0,8);
  await db.query('BEGIN');
  try{
   // The CI role seed intentionally does not provision all business capabilities.
   // Explicitly model permitted and denied actors inside this rollback-only fixture.
   await db.query(`insert into public.roles(role,name_ar,name_en,permissions,scope,is_active)
     values('owner','مالك','Owner','["accounts.view","reports.view"]'::jsonb,'branch',true),
           ('cashier','كاشير','Cashier','[]'::jsonb,'branch',true)
     on conflict(role) do update set permissions=excluded.permissions,is_active=true`);
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI agent A',$2),($3,'CI agent B',$4)",[orgA,'ci-agent-a-'+tag,orgB,'ci-agent-b-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id) values($1,'CI agent A',$2),($3,'CI agent B',$4)",[branchA,orgA,branchB,orgB]);
   for(const [id,branch,role,label] of [[owner,branchA,'owner','owner'],[cashier,branchA,'cashier','cashier'],[admin,null,'super_admin','admin']] as const){
    const email='ci-agent-'+label+'-'+tag+'@example.invalid';
    await db.query("insert into auth.users(id,email) values($1,$2)",[id,email]);
    await db.query("insert into public.users(id,email,username,full_name,branch_id,role,is_active) values($1,$2,$3,$4,$5,$6,true)",[id,email,'ci-agent-'+label+'-'+tag,'CI agent '+label,branch,role]);
   }
   await db.query("select set_config('app.register_branch','off',true)");
   for(const branch of [branchA,branchB]){
    const {rows}=await db.query("select id from public.chart_of_accounts where branch_id=$1 order by code limit 1",[branch]);
    const entry=randomUUID();
    await db.query("insert into public.journal_entries(id,entry_number,branch_id,posting_status) values($1,$2,$3,'POSTED')",[entry,'CI-AGENT-'+entry.slice(0,8),branch]);
    const count=branch===branchA?2:4;
    for(let i=0;i<count;i++)await db.query("insert into public.journal_entry_lines(journal_entry_id,account_id,debit,credit) values($1,$2,$3,$4)",[entry,rows[0].id,i%2===0?10:0,i%2===0?0:10]);
   }
   const state=async()=>(await db.query(`select
    (select jsonb_agg(to_jsonb(e) order by e.journal_line_id) from private.organization_journal_line_evidence_v2 e where e.branch_id=any($1::uuid[])) evidence,
    (select jsonb_agg(to_jsonb(o) order by o.id) from private.erp_domain_outbox_v2 o where o.branch_id=any($1::uuid[])) events,
    (select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_entries j where j.branch_id=any($1::uuid[])) journals`,[[branchA,branchB]])).rows[0];
   const before=await state();
   const read=async(actor:string,branch:string|null)=>{
    await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,actor?JSON.stringify({sub:actor,role:'authenticated'}):'']);
    await db.query('SET LOCAL ROLE authenticated');
    try{return (await db.query("select public.get_erp_agent_readiness_context_v2($1) result",[branch])).rows[0].result}
    finally{await db.query('RESET ROLE')}
   };
   expect(await read('',branchA)).toEqual({success:false,error:'AUTH_REQUIRED'});
   expect(await read(randomUUID(),branchA)).toEqual({success:false,error:'NOT_AUTHORIZED'});
   expect(await read(cashier,branchA)).toEqual({success:false,error:'NOT_AUTHORIZED'});
   expect(await read(owner,branchB)).toEqual({success:false,error:'NOT_AUTHORIZED'});
   expect(await read(owner,null)).toEqual({success:false,error:'NOT_AUTHORIZED'});
   await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[owner,JSON.stringify({sub:owner,role:'authenticated'})]);
   expect((await db.query("select public.can_permission('accounts.view') accounts,public.can_permission('reports.view') reports,public.user_may_access_branch($1) branch",[branchA])).rows[0]).toEqual({accounts:true,reports:true,branch:true});
   const own=await read(owner,branchA);
   expect(own).toEqual({success:true,organization_id:orgA,branch_id:branchA,read_only:true,agent_execution_enabled:false,
     journal_lines_with_identity_evidence:2,unmapped_journal_lines_at_posting:2,procurement_receipt_discrepancies:0,
     pending_or_failed_domain_events:1,domain_events_created_since_activation:1,next_review:'ACCOUNT_MAPPING_REVIEW'});
   expect(await read(admin,branchB)).toEqual({...own,organization_id:orgB,branch_id:branchB,
     journal_lines_with_identity_evidence:4,unmapped_journal_lines_at_posting:4});
   expect(await state()).toEqual(before);
   expect((await db.query(`select
     has_function_privilege('anon','public.get_erp_agent_readiness_context_v2(uuid)','EXECUTE') anon,
     has_function_privilege('service_role','public.get_erp_agent_readiness_context_v2(uuid)','EXECUTE') service,
     has_function_privilege('authenticated','public.get_erp_agent_readiness_context_v2(uuid)','EXECUTE') auth,
     has_table_privilege('authenticated','private.erp_domain_outbox_v2','SELECT') private_read,
     has_function_privilege('authenticated','private.claim_erp_domain_outbox_v2(text,integer)','EXECUTE') claim`)).rows[0]).toEqual({anon:false,service:false,auth:true,private_read:false,claim:false});
  }finally{await db.query('ROLLBACK')}
 });
});
