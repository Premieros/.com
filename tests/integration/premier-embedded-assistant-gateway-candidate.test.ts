import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?it:it.skip)('normal web assistant invokes the same audited branch operations without forging OAuth identity',async()=>{
  const db=new Client({connectionString:url});await db.connect();
  const q=(sql:string,args:unknown[]=[])=>(db.query(sql,args));
  const [org,otherOrg,branch,other,admin,manager,staff,client,sid,msid,ssid,webAdmin,webStaff]=Array.from({length:13},()=>randomUUID());
  const managerRole='knowledge_manager_'+randomUUID().slice(0,8),staffRole='knowledge_staff_'+randomUUID().slice(0,8);
  try{
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q(readFileSync(new URL('../../scripts/db/candidates/premier_company_knowledge_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
    await q(readFileSync(new URL('../../scripts/db/candidates/premier_assistant_provider_vault_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
    await q(readFileSync(new URL('../../scripts/db/candidates/premier_embedded_assistant_gateway_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
    await q(readFileSync(new URL('../../scripts/db/candidates/premier_embedded_assistant_runtime_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
    await q(readFileSync(new URL('../../scripts/db/candidates/premier_assistant_provider_probe_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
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
    await q('insert into auth.sessions(id,user_id) values($1,$2),($3,$4)',[webAdmin,admin,webStaff,staff]);
    let dbRole='authenticated';
    const identity=async(user:string,oauth:boolean,session:string)=>{
      dbRole=oauth?'premier_mcp_agent':'authenticated';
      const claims=JSON.stringify({sub:user,role:dbRole,session_id:session,...(oauth?{client_id:client}:{})});
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true)",[user,claims]);
    };
    const rpc=async(sql:string,args:unknown[]=[])=>{
      await q('SAVEPOINT web_rpc');await q(`SET LOCAL ROLE ${dbRole}`);
      try{const result=(await q(sql,args)).rows[0].v;await q('RESET ROLE');await q('RELEASE SAVEPOINT web_rpc');return result;}catch(e){await q('ROLLBACK TO SAVEPOINT web_rpc');await q('RELEASE SAVEPOINT web_rpc');throw e;}
    };

    const proof='synthetic_'+ 'X'.repeat(43);
    const web=(tool:string,target:string|null,args:object={},op:string|null=null,p=proof)=>rpc('select public.premier_web_assistant_call($1,$2,$3,$4,$5) v',[tool,target,JSON.stringify(args),op,p]);
    const read=(tool:string,target:string,args:object={})=>rpc('select public.premier_web_assistant_query($1,$2,$3,$4) v',[tool,target,JSON.stringify(args),proof]);
    const mcp=(tool:string,target:string|null,args:object={},op:string|null=null)=>rpc('select public.premier_mcp_call($1,$2,$3,$4) v',[tool,target,JSON.stringify(args),op]);
    await identity(admin,false,webAdmin);
    expect(await web('context',null)).toMatchObject({success:false,error:'UNAUTHORIZED'});
    await q("insert into private.premier_assistant_runtime_secret(token_hash,enabled) values(sha256(convert_to($1,'UTF8')),true)",[proof]);
    expect(await web('context',null,{},null,'bad')).toMatchObject({error:'UNAUTHORIZED'});
    expect(await web('context',null)).toMatchObject({success:true,role:'super_admin',tools:expect.arrayContaining(['open_shift'])});
    await identity(staff,false,webStaff);
    expect(await web('branch_capabilities',branch)).toMatchObject({success:true,tools:expect.arrayContaining([{tool:'list_products',write:false},{tool:'search_company_knowledge',write:false}])});
    expect(await read('list_products',branch)).toMatchObject({success:true,data:[]});
    expect(await read('list_products',other)).toMatchObject({success:false,error:'BRANCH_NOT_ALLOWED'});
    expect(await web('open_shift',branch,{},randomUUID())).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect(await web('unknown_sql',branch,{query:'select *'})).toMatchObject({success:false,error:'UNKNOWN_TOOL'});
    await identity(admin,false,webAdmin);
    const op=randomUUID();
    const opened=await web('open_shift',branch,{notes:'Synthetic embedded shift'},op);
    expect(opened).toMatchObject({success:true,shift_id:expect.any(String)});
    expect(await web('open_shift',branch,{notes:'Synthetic embedded shift'},op)).toMatchObject({success:true,shift_id:opened.shift_id,replayed:true});
    expect(await web('operation_status',branch,{},op)).toMatchObject({success:true,shift_id:opened.shift_id});
    expect((await q("select count(*)::int n from public.shifts where branch_id=$1 and status='open'",[branch])).rows[0].n).toBe(1);
    expect((await q("select channel,actor_id from private.premier_mcp_activity where operation_id=$1",[op])).rows).toEqual([{channel:'embedded',actor_id:admin}]);
    // Existing OAuth gateway must remain isolated, while its original session/link still works.
    expect((await q("select has_function_privilege('premier_mcp_agent','public.premier_web_assistant_call(text,uuid,jsonb,uuid,text)','execute') v")).rows[0].v).toBe(false);
    expect(await rpc('select public.premier_mcp_connections($1,$2) v',['enable',client])).toMatchObject({success:true});
    await identity(admin,true,sid);
    expect(await mcp('context',null)).toMatchObject({success:true});
    expect(await mcp('operation_status',branch,{},op)).toMatchObject({success:true,shift_id:opened.shift_id});
    await identity(admin,false,webAdmin);
    const key1=randomUUID(), key2=randomUUID(), reservation=randomUUID();
    const runtime=(target:string,action:string,args:object={},p=proof)=>rpc('select public.premier_assistant_provider_runtime($1,$2,$3,$4) v',[p,target,action,JSON.stringify(args)]);
    const synthetic={provider:'openrouter',account_id:'synthetic-account',label:'synthetic key',model:'openrouter/free',priority:100,envelope:{v:1,iv:'AAAAAAAAAAAAAAAA',ciphertext:'A'.repeat(40)},version:0};
    for(const key_id of [key1,key2]) expect(await rpc('select public.premier_assistant_provider_manage($1,$2) v',['save',JSON.stringify({...synthetic,id:key_id})])).toMatchObject({success:true});
    expect(await runtime(branch,'routes')).toMatchObject({success:true,routes:[]});
    await q("insert into private.premier_assistant_provider_activation(key_id,verified_version,verified_at,enabled) values($1,1,now(),true),($2,1,now(),true)",[key1,key2]);
    await identity(staff,false,webStaff);
    expect(await runtime(branch,'routes',{},'invalid')).toMatchObject({error:'UNAUTHORIZED'});
    const configured=await runtime(branch,'routes');
    expect(configured).toMatchObject({success:true,routes:expect.arrayContaining([expect.objectContaining({id:key1}),expect.objectContaining({id:key2})])});
    expect(JSON.stringify(configured)).not.toContain('ciphertext');
    expect(await runtime(other,'routes')).toMatchObject({error:'BRANCH_NOT_ALLOWED'});
    expect(await runtime(branch,'claim',{request_id:reservation,key_id:key1})).toMatchObject({success:true,key_id:key1,envelope:synthetic.envelope});
    expect(await runtime(branch,'claim',{request_id:reservation,key_id:key1})).toMatchObject({error:'ALREADY_RESERVED'});
    expect(await runtime(branch,'claim',{request_id:randomUUID(),key_id:key2})).toMatchObject({error:'QUOTA_EXHAUSTED'});
    expect(await runtime(branch,'cooldown',{request_id:randomUUID(),until_ms:Date.now()+90000})).toMatchObject({error:'INVALID_ARGUMENTS'});
    expect(await runtime(branch,'cooldown',{request_id:reservation,until_ms:Date.now()+90000})).toMatchObject({success:true});
    await identity(admin,false,webAdmin);
    expect(await rpc('select public.premier_assistant_provider_manage($1,$2) v',['save',JSON.stringify({...synthetic,id:key1,version:1})])).toMatchObject({success:true,version:2});
    expect((await runtime(branch,'routes')).routes).toEqual([expect.objectContaining({id:key2})]);
    // Probe uses the same global quota; only normal super-admin plus server proof can
    // read a cipher for a fixed synthetic verification. Refresh fixture timing only.
    const probe=(action:string,args:object={},p=proof)=>rpc('select public.premier_assistant_provider_probe($1,$2,$3) v',[p,action,JSON.stringify(args)]);
    await identity(staff,false,webStaff);
    expect(await probe('states')).toMatchObject({success:false,error:'NOT_ALLOWED'});
    await identity(admin,false,webAdmin);
    expect(await probe('states',{},'invalid')).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect(await probe('finish',{key_id:key1,version:2,request_id:randomUUID(),passed:true})).toMatchObject({error:'PROBE_NOT_PENDING'});
    expect(await probe('start',{key_id:key1,version:1,request_id:randomUUID()})).toMatchObject({error:'STALE_PROVIDER'});
    expect(await probe('start',{key_id:key1,version:2,request_id:randomUUID()})).toMatchObject({error:'QUOTA_EXHAUSTED'});
    await q("update private.premier_assistant_quota set last_attempt=clock_timestamp()-interval '10 seconds',cooldown_until='-infinity'");
    const probeId=randomUUID();
    expect(await probe('start',{key_id:key1,version:2,request_id:probeId})).toMatchObject({success:true,id:key1,version:2,envelope:synthetic.envelope});
    expect((await runtime(branch,'routes')).routes).toEqual([expect.objectContaining({id:key2})]);
    expect(await probe('finish',{key_id:key1,version:2,request_id:probeId,passed:true})).toMatchObject({success:true,active:true});
    expect(await probe('finish',{key_id:key1,version:2,request_id:probeId,passed:true})).toMatchObject({error:'PROBE_NOT_PENDING'});
    const states=await probe('states');
    expect(states.states).toEqual(expect.arrayContaining([{id:key1,version:2,active:true},{id:key2,version:1,active:true}]));
    expect(JSON.stringify(states)).not.toContain('ciphertext');
    expect((await q("select attempts from private.premier_assistant_quota where provider='openrouter'")).rows[0].attempts).toBe(2);
    expect(await probe('deactivate',{key_id:key1,version:2})).toMatchObject({success:true,active:false});
    expect((await runtime(branch,'routes')).routes).toEqual([expect.objectContaining({id:key2})]);
    await q("update private.premier_assistant_runtime_secret set enabled=false");
    expect(await web('context',null)).toMatchObject({success:false,error:'UNAUTHORIZED'});
  } finally {await q('ROLLBACK');await db.end();}
},30000);
