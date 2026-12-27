import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?it:it.skip)('restricts encrypted provider storage to super admin, never returns key ciphertext',async()=>{
  const db=new Client({connectionString:url});await db.connect();
  const q=(sql:string,args:unknown[]=[])=>(db.query(sql,args));
  const [org,otherOrg,branch,other,admin,manager,staff,client,sid,msid,ssid,doc]=Array.from({length:12},()=>randomUUID());
  const managerRole='knowledge_manager_'+randomUUID().slice(0,8),staffRole='knowledge_staff_'+randomUUID().slice(0,8);
  try{
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    const installed=await q("select to_regclass('private.premier_company_documents') is not null and to_regclass('private.premier_assistant_provider_keys') is not null and to_regclass('private.premier_assistant_runtime_secret') is not null and to_regprocedure('public.premier_assistant_provider_runtime(text,uuid,text,jsonb)') is not null and to_regprocedure('public.premier_assistant_provider_probe(text,text,jsonb)') is not null as ok");
    expect(installed.rows[0].ok).toBe(true);
    await q("insert into public.organizations(id,name,slug,business_type) values($1,'Knowledge CI',$1::uuid::text,'retail'),($2,'Other Knowledge',$2::uuid::text,'retail')",[org,otherOrg]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'Knowledge branch',$3,true),($2,'Other branch',$4,true)",[branch,other,org,otherOrg]);
    await q("insert into public.subscriptions(tenant_id,plan_id,status,trial_ends_at,auto_renew) select $1,id,'trialing',now()+interval '14 days',false from public.plans order by id limit 1",[org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'مدير','Manager','[\"settings.manage\"]','branch',true),($2,'موظف','Staff','[\"products.view\"]','branch',true)",[managerRole,staffRole]);
    await q("select set_config('app.register_branch','on',true)");
    for(const [user,r] of [[admin,'super_admin'],[manager,managerRole],[staff,staffRole]]){
      await q("insert into auth.users(id,email) values($1,$2)",[user,user+'@ci.invalid']);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator',$3,$4,true)",[user,user+'@ci.invalid',r,branch]);
    }
    await q("select set_config('app.register_branch','off',true)");
    await q('alter table auth.sessions add column if not exists oauth_client_id uuid');
    await q("insert into auth.sessions(id,user_id,oauth_client_id) values($1,$2,$7),($3,$4,$7),($5,$6,$7)",[sid,admin,msid,manager,ssid,staff,client]);
    let dbRole='authenticated';
    const identity=async(user:string,oauth:boolean,session:string)=>{
      dbRole=oauth?'premier_mcp_agent':'authenticated';
      const claims=JSON.stringify({sub:user,role:dbRole,session_id:session,...(oauth?{client_id:client}:{})});
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true)",[user,claims]);
    };
    const rpc=async(sql:string,args:unknown[]=[])=>{
      await q('SAVEPOINT vault_rpc');
      await q(`SET LOCAL ROLE ${dbRole}`);
      try { const value=(await q(sql,args)).rows[0].v; await q('RESET ROLE'); await q('RELEASE SAVEPOINT vault_rpc'); return value; }
      catch(error){await q('ROLLBACK TO SAVEPOINT vault_rpc');await q('RELEASE SAVEPOINT vault_rpc');throw error;}
    };

    const manage=(action:string,args:object={})=>rpc('select public.premier_assistant_provider_manage($1,$2) v',[action,JSON.stringify(args)]);
    const synthetic={id:doc,version:0,provider:'openrouter',account_id:'test-account',label:'test-key',model:'openrouter/free',priority:100,envelope:{v:1,iv:'AAAAAAAAAAAAAAAA',ciphertext:'A'.repeat(40)}};
    await identity(manager,false,msid);
    expect(await manage('list')).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect(await manage('save',synthetic)).toMatchObject({success:false,error:'NOT_ALLOWED'});
    await identity(admin,false,sid);
    expect(await manage('save',{...synthetic,key:'no-plaintext'})).toMatchObject({success:false,error:'INVALID_ARGUMENTS'});
    expect(await manage('save',{...synthetic,model:'paid/model'})).toMatchObject({success:false,error:'INVALID_ARGUMENTS'});
    expect(await manage('save',synthetic)).toMatchObject({success:true,id:doc,version:1});
    const list=await manage('list');
    expect(list).toMatchObject({success:true,rows:[{id:doc,provider:'openrouter',version:1,label:'test-key'}]});
    expect(JSON.stringify(list)).not.toContain('ciphertext');
    expect(await manage('save',synthetic)).toMatchObject({success:false,error:'STALE_PROVIDER'});
    expect(await manage('save',{...synthetic,version:1,account_id:'wrong-account'})).toMatchObject({success:false,error:'STALE_PROVIDER'});
    const grants=await q("select has_table_privilege('authenticated','private.premier_assistant_provider_keys','SELECT') browser,has_table_privilege('premier_mcp_agent','private.premier_assistant_provider_keys','SELECT') agent,has_function_privilege('premier_mcp_agent','public.premier_assistant_provider_manage(text,jsonb)','EXECUTE') agent_manage");
    expect(grants.rows[0]).toEqual({browser:false,agent:false,agent_manage:false});
    await identity(staff,false,ssid);
    expect(await manage('remove',{id:doc,version:1})).toMatchObject({success:false,error:'NOT_ALLOWED'});
    await identity(admin,false,sid);
    expect(await manage('remove',{id:doc,version:0})).toMatchObject({success:false,error:'STALE_PROVIDER'});
    expect(await manage('remove',{id:doc,version:1})).toMatchObject({success:true,removed:true});
    expect(await manage('list')).toMatchObject({success:true,rows:[]});
    // The canonical migration is installed by the disposable database baseline.
    // Rehearse rollback/refusal in this isolated transaction only.
    await q('RESET ROLE');
    const priorRuntime=(await q("select md5(pg_get_functiondef('public.premier_assistant_provider_runtime(text,uuid,text,jsonb)'::regprocedure)) runtime, md5(pg_get_functiondef('public.premier_assistant_provider_probe(text,text,jsonb)'::regprocedure)) probe")).rows[0];
    const nv={...synthetic,provider:'nvidia',model:'nvidia/nemotron-3.5-decision-8b'};
    await identity(manager,false,msid);
    expect(await manage('save',nv)).toMatchObject({success:false,error:'NOT_ALLOWED'});
    await identity(admin,false,sid);
    expect(await manage('save',{...nv,model:'nvidia/unknown'})).toMatchObject({success:false,error:'INVALID_ARGUMENTS'});
    expect(await manage('save',nv)).toMatchObject({success:true,id:doc,version:1});
    const after=await manage('list');
    expect(after).toMatchObject({success:true,rows:[{id:doc,provider:'nvidia',version:1}]});
    expect(JSON.stringify(after)).not.toContain('ciphertext');
    expect((await q('select count(*)::int as n from private.premier_assistant_provider_activation where key_id=$1',[doc])).rows[0].n).toBe(0);
    expect((await q("select md5(pg_get_functiondef('public.premier_assistant_provider_runtime(text,uuid,text,jsonb)'::regprocedure)) runtime, md5(pg_get_functiondef('public.premier_assistant_provider_probe(text,text,jsonb)'::regprocedure)) probe")).rows[0]).toEqual(priorRuntime);

    const reverse=readFileSync(new URL('../../scripts/db/rollback/20261227195711_premier_nvidia_prototype_storage_reverse.sql',import.meta.url),'utf8');
    await q('SAVEPOINT nv_rollback_guard');
    await expect(q(reverse)).rejects.toThrow('PREMIER_NVIDIA_KEYS_EXIST_ROLLBACK_REFUSED');
    await q('ROLLBACK TO SAVEPOINT nv_rollback_guard');await q('RELEASE SAVEPOINT nv_rollback_guard');
    expect(await manage('list')).toMatchObject({success:true,rows:[{id:doc,provider:'nvidia',version:1}]});
    expect(await manage('remove',{id:doc,version:1})).toMatchObject({success:true,removed:true});
    await q(reverse);
    expect(await manage('save',nv)).toMatchObject({success:false,error:'INVALID_ARGUMENTS'});
    await q(readFileSync(new URL('../../supabase/migrations/20261227195711_premier_nvidia_prototype_storage.sql',import.meta.url),'utf8'));
    expect(await manage('save',nv)).toMatchObject({success:true,id:doc,version:1});
    expect(await manage('remove',{id:doc,version:1})).toMatchObject({success:true,removed:true});

  } finally {await q('ROLLBACK');await db.end();}
},30000);
