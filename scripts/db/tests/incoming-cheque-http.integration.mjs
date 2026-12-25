// Disposable final baseline only: the preceding concurrency test committed
// proposal objects into a discarded local database. No hosted access.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const url = new URL(process.env.SUPABASE_DB_URL || '');
assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.env.INCOMING_CHEQUE_HTTP_CI_ONLY === 'true'
  && ['localhost','127.0.0.1'].includes(url.hostname) && process.env.PGRST_TEST_BINARY);
const db = new pg.Client({connectionString:url.toString()});
await db.connect();
let server;
const query = (sql,args=[]) => db.query(sql,args);
const scalar = async (sql,args=[]) => (await query(sql,args)).rows[0].result;
const proposal = async name => query(await readFile('supabase/proposals/'+name+'.sql','utf8'));
try {
  assert.equal(await scalar('select auth.is_ci_stub() result'),true);
  assert.ok(await scalar("select to_regprocedure('public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb)') is not null result"));
  await query('BEGIN');
  await proposal('finance_incoming_cheque_lifecycle_choices');
  await proposal('finance_incoming_cheque_journal_evidence');
  await proposal('finance_incoming_cheque_api_disable_CI_ONLY');
  await proposal('finance_organization_addon_controls');
  await query("REVOKE EXECUTE ON FUNCTION public.finance_incoming_cheque_record(uuid,uuid,uuid,text,uuid,uuid,numeric,date,date) FROM public,anon,authenticated,service_role");
  const [org,branch,actor,viewer,customer,sale,holding,operation,instrument] = Array.from({length:9},()=>randomUUID());
  const number='HTTP-'+operation.slice(0,8);
  const otherBranch=randomUUID();
  await query("insert into public.organizations(id,name,slug,business_type) values($1,'CI cheque HTTP',$1::uuid::text,'restaurant')",[org]);
  await query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI cheque HTTP',$2,true)",[branch,org]);
  await query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI other unadmitted branch',$2,true)",[otherBranch,org]);
  await query("select set_config('app.register_branch','on',true)");
  for(const [id,role] of [[actor,'super_admin'],[viewer,'cashier']]){
    await query('insert into auth.users(id,email) values($1,$2)',[id,id+'@ci.invalid']);
    await query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI HTTP actor',$3,$4,true)",[id,id+'@ci.invalid',role,branch]);
  }
  await query("select set_config('app.register_branch','off',true)");
  await query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
  await query('select public.seed_account_mappings($1)',[branch]);
  await query("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,'CI-CHQ-HTTP','CI cheque holding','asset')",[holding,branch]);
  await query("insert into public.customers(id,branch_id,name,customer_type) values($1,$2,'CI cheque HTTP customer','employee')",[customer,branch]);
  await query("insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,refunded_amount,status,payment_method) values($1,$2,$3,$4,100,100,0,0,'completed','credit')",[sale,branch,customer,number]);
  await query('COMMIT');

  // Only in this stub CI database, simulate managed Auth using the actual
  // signed JWT GUC set by PostgREST, not request headers or app.user_id.
  const secret=randomBytes(32).toString('hex');
  const password=randomBytes(24).toString('hex');
  await query(`CREATE ROLE cheque_ci_authenticator LOGIN NOINHERIT PASSWORD '${password}';
    GRANT anon,authenticated,premier_mcp_agent TO cheque_ci_authenticator;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(auth.jwt()->>'sub','')::uuid $$;`);
  const jwt=(claims)=>{
    const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const payload=enc({alg:'HS256',typ:'JWT'})+'.'+enc({exp:Math.floor(Date.now()/1000)+600,...claims});
    return payload+'.'+createHmac('sha256',secret).update(payload).digest('base64url');
  };
  const normal=jwt({sub:actor,role:'authenticated'});
  const cashier=jwt({sub:viewer,role:'authenticated'});
  const mcp=jwt({sub:actor,role:'premier_mcp_agent',client_id:randomUUID()});
  const connection=new URL(url);connection.username='cheque_ci_authenticator';connection.password=password;
  const base='http://127.0.0.1:5701';
  server=spawn(process.env.PGRST_TEST_BINARY,[],{env:{...process.env,PGRST_DB_URI:connection.toString(),
    PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_PRE_REQUEST:'public.premier_mcp_request_guard',
    PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:'5701',PGRST_JWT_SECRET:secret,PGRST_DB_POOL:'2'},stdio:['ignore','ignore','ignore']});
  let spawnError; server.on('error',e=>{spawnError=e;});
  for(let i=0;i<120;i++){
    if(spawnError) throw spawnError;
    if(server.exitCode!==null)throw new Error('PostgREST exited before ready');
    try{const r=await fetch(base+'/',{signal:AbortSignal.timeout(1000)});if(r.ok)break;}catch{}
    if(i===119)throw new Error('PostgREST not ready');await delay(250);
  }
  const rpc=async(name,body,token=normal,headers={})=>{
    const resp=await fetch(base+'/rpc/'+name,{method:'POST',headers:{'Content-Type':'application/json',
      ...(token?{Authorization:'Bearer '+token}:{}),...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    return {status:resp.status,data:await resp.json()};
  };
  const allow=async(name,body,token=normal)=>{const r=await rpc(name,body,token);assert.equal(r.status,200,name+': '+JSON.stringify(r.data));return r.data;};
  const deny=async(name,body,token=normal,headers={})=>{const r=await rpc(name,body,token,headers);assert.ok(r.status>=400 && r.status<500,name+' expected 4xx, got '+r.status);return r;};
  const list={p_branch:branch,p_after_due:null,p_after_id:null};
  const listName='finance_incoming_cheque_list';
  await deny(listName,list);
  const stateName='finance_incoming_cheque_pilot_state',stateBody={p_branch:branch};
  await deny(stateName,stateBody);
  const setupBody={p_branch:branch,p_after_id:null},configBody={p_branch:branch,p_holding:holding};
  // No default setup grant: separately staged for this disposable HTTP proof.
  await deny('finance_incoming_cheque_setup',setupBody);
  await deny('finance_incoming_cheque_configure',configBody);
  await proposal('finance_incoming_cheque_setup_grants_CI_ONLY');
  await proposal('finance_incoming_cheque_api_grants_CI_ONLY');
  await proposal('finance_organization_addon_grants_CI_ONLY');
  await query("NOTIFY pgrst, 'reload schema'");
  await delay(750);
  assert.deepEqual(await allow(stateName,stateBody),{branch_id:branch,enabled:false,configured:false});
  await deny(stateName,stateBody,cashier);
  await deny(stateName,stateBody,null);
  await deny(stateName,{p_branch:randomUUID()});
  await deny('finance_incoming_cheque_setup',setupBody,cashier);
  await deny('finance_incoming_cheque_configure',configBody,cashier);
  await deny('finance_incoming_cheque_configure',configBody,null);
  assert.equal((await deny('finance_incoming_cheque_configure',configBody)).data.message,'CHEQUE_PILOT_NOT_ENABLED');
  assert.equal(await scalar('select count(*)::int result from private.finance_instrument_posting_accounts where branch_id=$1',[branch]),0);
  const addonCatalog={p_organization_id:org},addonScope={p_branch_ids:[branch]};
  const addonToggle={p_organization_id:org,p_branch_id:branch,p_feature_key:'incoming_cheques',p_enabled:true};
  const addonState=(admitted,enabled)=>({rows:[{branch_id:branch,feature_key:'incoming_cheques',admitted,enabled}]});
  assert.deepEqual(await allow('get_branch_addon_availability',addonScope),addonState(false,false));
  assert.equal((await allow('get_organization_addon_catalog',addonCatalog)).rows.find(r=>r.branch_id===branch).admitted,false);
  await deny('set_organization_branch_addon',{...addonToggle,p_branch_id:otherBranch});
  await deny('get_organization_addon_catalog',addonCatalog,cashier);
  await deny('get_branch_addon_availability',addonScope,null);
  await deny('get_branch_addon_availability',{p_branch_ids:[branch,branch]});
  await deny('get_branch_addon_availability',{p_branch_ids:[randomUUID()]});
  await deny('set_organization_branch_addon',addonToggle,cashier);
  await deny('set_organization_branch_addon',addonToggle,null);
  assert.equal((await deny('set_organization_branch_addon',addonToggle)).data.message,'ADDON_BRANCH_NOT_ADMITTED');
  await query('insert into private.finance_incoming_cheque_pilots(branch_id,enabled) values($1,false)',[branch]);
  assert.deepEqual(await allow('get_branch_addon_availability',addonScope),addonState(true,false));
  await deny('set_organization_branch_addon',{...addonToggle,p_organization_id:randomUUID()});
  await deny('set_organization_branch_addon',{...addonToggle,p_feature_key:'unknown'});
  assert.equal((await allow('set_organization_branch_addon',addonToggle)).enabled,true);
  assert.deepEqual(await allow('get_branch_addon_availability',addonScope),addonState(true,true));
  const catalogue=(await allow('get_organization_addon_catalog',addonCatalog)).rows;
  assert.equal(catalogue.find(r=>r.branch_id===branch).enabled,true);
  assert.equal(catalogue.find(r=>r.branch_id===otherBranch).admitted,false);
  assert.equal(catalogue.find(r=>r.branch_id===otherBranch).enabled,false);

  assert.deepEqual(await allow(stateName,stateBody),{branch_id:branch,enabled:true,configured:false});
  const beforeSetup=await allow('finance_incoming_cheque_setup',setupBody);
  assert.equal(beforeSetup.ready,false);
  assert.deepEqual(beforeSetup.rows.map(r=>r.id),[holding]);
  const configured=await allow('finance_incoming_cheque_configure',configBody);
  assert.equal(configured.holding_account_id,holding);
  const afterSetup=await allow('finance_incoming_cheque_setup',setupBody);
  assert.equal(afterSetup.ready,true);
  assert.equal(afterSetup.holding_account_id,holding);
  assert.deepEqual(await allow('finance_incoming_cheque_configure',configBody),configured);
  assert.deepEqual(await allow(stateName,stateBody),{branch_id:branch,enabled:true,configured:true});
  assert.deepEqual((await allow(listName,list)).rows,[]);
  assert.equal((await allow('finance_incoming_cheque_customers',{p_branch:branch,p_after_id:null})).rows[0].id,customer);
  const invoice={p_branch:branch,p_party:customer,p_after_created_at:null,p_after_id:null};
  assert.equal((await allow('finance_incoming_cheque_collectible_invoices',invoice)).rows[0].open_amount,'100.00');
  const today=await scalar("select (now() at time zone 'Africa/Cairo')::date::text result");
  const submit={p_operation:operation,p_actor:actor,p_branch:branch,p_instrument:instrument,p_action:'receive',p_mode:'submit',
    p_payload:{number,customer_id:customer,sale_id:sale,amount:'25.00',issued_on:today,due_on:today}};
  // All denials before the successful attempt: no tombstone or partial write.
  await deny('finance_incoming_cheque_attempt',submit,null);
  await deny('finance_incoming_cheque_attempt',submit,cashier);
  await deny('finance_incoming_cheque_attempt',{...submit,p_actor:viewer});
  const absentBranch=randomUUID();
  const absentSubmit=await deny('finance_incoming_cheque_attempt',{...submit,p_branch:absentBranch});
  assert.equal(absentSubmit.data.message,'NOT_ALLOWED','unknown branch must fail authorization, not a foreign key');
  const absentResolve=await deny('finance_incoming_cheque_attempt',{...submit,p_branch:absentBranch,p_mode:'resolve',p_payload:null});
  assert.equal(absentResolve.data.message,'NOT_ALLOWED');
  await deny('finance_incoming_cheque_attempt',submit,mcp);
  await deny('finance_incoming_cheque_attempt',submit,jwt({sub:actor,role:'authenticated',client_id:randomUUID()}));
  const bad=normal.split('.').slice(0,2).join('.')+'.invalid';
  assert.equal((await deny('finance_incoming_cheque_attempt',submit,bad)).status,401);
  await deny('finance_incoming_cheque_attempt',submit,cashier,{'request.jwt.claims':JSON.stringify({sub:actor,role:'authenticated'})});
  await deny('finance_incoming_cheque_record',{p_id:instrument,p_request:operation,p_branch:branch,p_number:number,p_customer:customer,p_sale:sale,p_amount:25,p_issue:today,p_due:today});
  assert.equal(await scalar('select count(*)::int result from private.finance_incoming_cheque_attempts where operation_id=$1',[operation]),0);
  // Pause is authoritative even for a valid super admin, not merely hidden UI.
  assert.equal((await allow('set_organization_branch_addon',{...addonToggle,p_enabled:false})).enabled,false);
  assert.deepEqual(await allow('get_branch_addon_availability',addonScope),addonState(true,false));
  const blockedOperation=randomUUID(),blockedInstrument=randomUUID();
  const blocked=await allow('finance_incoming_cheque_attempt',{...submit,p_operation:blockedOperation,p_instrument:blockedInstrument});
  assert.equal(blocked.status,'rejected');assert.equal(blocked.error,'CHEQUE_PILOT_NOT_ENABLED');
  assert.equal(await scalar('select count(*)::int result from private.finance_instruments where id=$1',[blockedInstrument]),0);
  assert.equal((await allow('set_organization_branch_addon',addonToggle)).enabled,true);
  assert.deepEqual(await allow('finance_incoming_cheque_attempt',{...submit,p_operation:blockedOperation,p_instrument:blockedInstrument}),blocked);
  const result=await allow('finance_incoming_cheque_attempt',submit);
  assert.equal(result.status,'posted');
  assert.equal(result.state,'pending');
  assert.deepEqual(await allow('finance_incoming_cheque_attempt',submit),result);
  assert.deepEqual(await allow('finance_incoming_cheque_attempt',{...submit,p_mode:'resolve',p_payload:null}),result);
  const evidence={p_operation:operation,p_actor:actor,p_branch:branch,p_instrument:instrument,p_action:'receive',p_journal:result.journal_id};
  assert.equal((await allow('finance_incoming_cheque_journal_evidence',evidence)).posted,true);
  await deny('finance_incoming_cheque_journal_evidence',{...evidence,p_journal:randomUUID()});
  await deny('finance_incoming_cheque_journal_evidence',evidence,cashier);
  const positions={p_branch:branch,p_sales:[sale]};
  assert.equal((await allow('finance_incoming_cheque_sale_positions',positions)).rows[0].open_amount,'75.00');
  assert.equal((await allow('finance_incoming_cheque_collectible_invoices',invoice)).rows[0].instrument_paid,'25.00');
  assert.equal((await allow(listName,list)).rows[0].id,instrument);
  assert.equal((await allow('finance_incoming_cheque_lifecycle_choices',{p_branch:branch,p_instrument:instrument,p_action:'clear',p_after_id:null})).instrument_id,instrument);
  await deny('finance_incoming_cheque_sale_positions',{...positions,p_branch:randomUUID()});
  const privateTable=await fetch(base+'/finance_incoming_cheque_attempts?select=operation_id',{headers:{Authorization:'Bearer '+normal,'Accept-Profile':'private'}});
  assert.ok(privateTable.status>=400 && privateTable.status<500,'private schema exposed or server error');
  const signatures=['finance_incoming_cheque_record(uuid,uuid,uuid,text,uuid,uuid,numeric,date,date)','finance_instrument_receive_cheque(uuid,uuid)'];
  for(const sig of signatures) for(const role of ['anon','authenticated','service_role'])
    assert.equal(await scalar("select has_function_privilege($1,'public.'||$2,'EXECUTE') result",[role,sig]),false);
  for(const role of ['anon','authenticated','service_role'])
    assert.equal(await scalar("select has_table_privilege($1,'private.finance_incoming_cheque_attempts','SELECT,INSERT,UPDATE,DELETE') result",[role]),false);
  assert.equal(await scalar("select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='finance_instrument_recognition'",[instrument]),1);
  assert.equal(Number(await scalar('select paid_amount result from public.sales where id=$1',[sale])),0);
  const aging=async()=>{const rows=await allow('get_ar_aging',{p_branch_id:branch,p_as_of:today});return Number(rows.find(x=>x.customer_id===customer).open_amount);};
  assert.equal(await aging(),75);
  assert.equal(Number((await allow('get_aging_summary',{p_branch_id:branch,p_as_of:today})).ar_open),75);
  assert.equal((await allow('set_organization_branch_addon',{...addonToggle,p_enabled:false})).enabled,false);
  assert.deepEqual(await allow('get_branch_addon_availability',addonScope),addonState(true,false));
  assert.deepEqual(await allow(stateName,stateBody),{branch_id:branch,enabled:false,configured:true});
  assert.deepEqual(await allow('finance_incoming_cheque_attempt',submit),result);
  assert.deepEqual(await allow('finance_incoming_cheque_attempt',{...submit,p_mode:'resolve',p_payload:null}),result);
  assert.equal((await allow('finance_incoming_cheque_journal_evidence',evidence)).posted,true);
  assert.equal(await aging(),75);
  for(const role of ['anon','authenticated','service_role']){
    assert.equal(await scalar("select has_table_privilege($1,'private.finance_incoming_cheque_pilots','SELECT,INSERT,UPDATE,DELETE') result",[role]),false);
    assert.equal(await scalar("select has_function_privilege($1,'private.finance_incoming_cheque_require_pilot(uuid)','EXECUTE') result",[role]),false);
  }
  const lockedSetup=await allow('finance_incoming_cheque_setup',setupBody);
  assert.equal(lockedSetup.locked,true);assert.deepEqual(lockedSetup.rows,[]);
  await proposal('finance_incoming_cheque_setup_disable_CI_ONLY');
  await proposal('finance_incoming_cheque_api_disable_CI_ONLY');
  await proposal('finance_organization_addon_disable_CI_ONLY');
  await query("NOTIFY pgrst, 'reload schema'");
  await delay(750);
  await deny('finance_incoming_cheque_attempt',submit);
  await deny('set_organization_branch_addon',addonToggle);
  assert.deepEqual(await allow('get_branch_addon_availability',addonScope),addonState(true,false));
  await deny(listName,list);
  await deny(stateName,stateBody);
  await deny('finance_incoming_cheque_setup',setupBody);
  await deny('finance_incoming_cheque_configure',configBody);
  assert.equal(await aging(),75);
  assert.equal(Number((await allow('get_aging_summary',{p_branch_id:branch,p_as_of:today})).ar_open),75);
  assert.equal(await scalar("select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='finance_instrument_recognition'",[instrument]),1);
  console.log('PASS signed HTTP: eight scoped RPCs + setup, anonymous/cashier/spoofed actor and branch/tampered/MCP denial, one recognition after replay, fresh evidence and native AR survives API disablement.');
} finally {
  if(server)server.kill();
  await db.end();
}
