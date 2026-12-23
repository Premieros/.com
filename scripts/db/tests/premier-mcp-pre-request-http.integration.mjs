// Isolated CI database only. Requires a local PostgREST executable and the full
// canonical migration replay. Never use a hosted Supabase endpoint here.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import pg from 'pg';
const database = new URL(process.env.SUPABASE_DB_URL || '');
assert.ok(['127.0.0.1','localhost'].includes(database.hostname), 'Disposable local PostgreSQL required');
assert.ok(process.env.PGRST_TEST_BINARY, 'Set PGRST_TEST_BINARY to a local PostgREST executable');
const db = new pg.Client({ connectionString: database.toString() });
await db.connect();
let rest;
try {
  assert.equal((await db.query('select auth.is_ci_stub() ok')).rows[0].ok,true,'CI auth fixture required');
  const old=await readFile(join(process.cwd(),'supabase/migrations/20261221185000_premier_mcp_oauth_role.sql'),'utf8');
  const original=old.match(/CREATE OR REPLACE FUNCTION public\.premier_mcp_request_guard\(\)[\s\S]+?\$guard\$;/)?.[0];
  assert.ok(original,'Original guard source required');
  const migration=await readFile(join(process.cwd(),'supabase/migrations/20261222120507_premier_mcp_pre_request_claims.sql'),'utf8');
  // Model the actual managed Auth loss of schema USAGE. Stub functions read
  // real HTTP request GUCs only in this disposable test database.
  await db.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator LOGIN NOINHERIT; END IF; END $$;
    GRANT anon,authenticated,premier_mcp_agent TO authenticator;
    REVOKE USAGE ON SCHEMA auth FROM premier_mcp_agent;
    ALTER TABLE auth.sessions ADD COLUMN IF NOT EXISTS oauth_client_id uuid;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claims',true)::jsonb->>'sub','')::uuid $$;`);
  const [org,branch,actor,client,sid]=Array.from({length:5},()=>randomUUID());
  await db.query('BEGIN');
  await db.query("insert into public.organizations(id,name,slug,business_type) values($1,'MCP guard lab',$1::uuid::text,'retail')",[org]);
  await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'MCP guard branch',$2,true)",[branch,org]);
  await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
  await db.query("select set_config('app.register_branch','on',true)");
  await db.query('insert into auth.users(id,email) values($1,$2)',[actor,`${actor}@ci.invalid`]);
  await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'MCP guard fixture','super_admin',$3,true)",[actor,`${actor}@ci.invalid`,branch]);
  await db.query('insert into auth.sessions(id,user_id,oauth_client_id) values($1,$2,$3)',[sid,actor,client]);
  await db.query('COMMIT');
  await db.query(original);
  const secret=randomBytes(32).toString('hex');
  const token=(claims)=>{
    const enc=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload=`${enc({alg:'HS256',typ:'JWT'})}.${enc({sub:actor,exp:Math.floor(Date.now()/1000)+360,session_id:sid,...claims})}`;
    return `${payload}.${createHmac('sha256',secret).update(payload).digest('base64url')}`;
  };
  const normal=token({role:'authenticated'}),oauth=token({role:'premier_mcp_agent',client_id:client});
  const authDb=new URL(database);authDb.username='authenticator';authDb.password='';
  const port=5700;
  rest=spawn(process.env.PGRST_TEST_BINARY,[],{env:{...process.env,PGRST_DB_URI:authDb.toString(),PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_PRE_REQUEST:'public.premier_mcp_request_guard',PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(port),PGRST_JWT_SECRET:secret,PGRST_DB_POOL:'1'},stdio:['ignore','ignore','ignore']});
  const base=`http://127.0.0.1:${port}`;
  for(let i=0;i<60;i++){const ready=await new Promise(resolve=>{const socket=createConnection({host:'127.0.0.1',port});socket.on('connect',()=>{socket.destroy();resolve(true);});socket.on('error',()=>resolve(false));});if(ready)break;if(i===59)throw new Error('Local PostgREST did not start');await new Promise(resolve=>setTimeout(resolve,100));}
  const rpc=async(name,body,bearer,extra={})=>{
    const res=await fetch(`${base}/rpc/${name}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${bearer}`,...extra},body:JSON.stringify(body)});
    return {status:res.status,data:await res.json()};
  };
  const before=await rpc('premier_mcp_call',{p_tool:'context'},oauth);
  console.log('Original first OAuth request:',before.status,before.data.code??before.data.error??'',before.data.message??'');
  assert.equal(before.status,403);assert.match(before.data.message,/permission denied for schema auth/i);
  await db.query(migration);
  const enable=await rpc('premier_mcp_connections',{p_action:'enable',p_client_id:client},normal);assert.equal(enable.data.success,true);
  const after=await rpc('premier_mcp_call',{p_tool:'context'},oauth);
  assert.equal(after.status,200);assert.equal(after.data.success,true);assert.equal(after.data.advanced,true);
  const read=await rpc('premier_mcp_query',{p_tool:'list_products',p_branch_id:branch,p_args:{}},oauth);
  assert.equal(read.status,200);assert.equal(read.data.success,true);
  const customerOperation=randomUUID();
  const partyRequest={p_tool:'create_customer',p_branch_id:branch,p_args:{name:'Synthetic HTTP customer'},p_operation_id:customerOperation};
  const partyCreated=await rpc('premier_mcp_call',partyRequest,oauth);
  assert.equal(partyCreated.status,200);assert.equal(partyCreated.data.success,true);
  const partyReplay=await rpc('premier_mcp_call',partyRequest,oauth);
  assert.equal(partyReplay.data.customer_id,partyCreated.data.customer_id);assert.equal(partyReplay.data.replayed,true);
  const partyRead=await rpc('premier_mcp_query',{p_tool:'list_customers',p_branch_id:branch,p_args:{search:'Synthetic HTTP customer'}},oauth);
  assert.equal(partyRead.data.data.length,1);assert.equal(partyRead.data.data[0].id,partyCreated.data.customer_id);
  const cap=await rpc('premier_mcp_call',{p_tool:'branch_capabilities',p_branch_id:branch,p_args:{}},oauth);
  assert.equal(cap.data.success,true);assert.ok(cap.data.tools.some(t=>t.tool==='create_customer'&&t.write));
  const catalogRequest={p_tool:'create_category',p_branch_id:branch,p_args:{name:'Synthetic HTTP category'},p_operation_id:randomUUID()};
  const cat=await rpc('premier_mcp_call',catalogRequest,oauth);assert.equal(cat.data.success,true);
  const catReplay=await rpc('premier_mcp_call',catalogRequest,oauth);assert.equal(catReplay.data.category_id,cat.data.category_id);assert.equal(catReplay.data.replayed,true);
  const catRead=await rpc('premier_mcp_query',{p_tool:'list_categories',p_branch_id:branch,p_args:{search:'Synthetic HTTP category'}},oauth);assert.equal(catRead.data.data.length,1);assert.equal(catRead.data.data[0].id,cat.data.category_id);
  const directCategory=await fetch(base+'/categories?select=id&limit=1',{headers:{authorization:'Bearer '+oauth}});assert.equal(directCategory.status,403);
  const directParty=await fetch(base+'/customers?select=id&limit=1',{headers:{authorization:'Bearer '+oauth}});assert.equal(directParty.status,403);
  const wrongBranch=await rpc('premier_mcp_call',{...partyRequest,p_branch_id:randomUUID(),p_operation_id:randomUUID()},oauth);
  assert.equal(wrongBranch.data.error,'BRANCH_NOT_ALLOWED');
  const denied=await fetch(base+'/products?select=id&limit=1',{headers:{authorization:`Bearer ${oauth}`,'request.jwt.claims':'{"role":"authenticated"}'}});assert.equal(denied.status,403);
  const browser=await fetch(base+'/products?select=id&limit=1',{headers:{authorization:`Bearer ${normal}`}});assert.equal(browser.status,200);
  const wrongRole=await rpc('premier_mcp_call',{p_tool:'context'},token({role:'authenticated',client_id:client}));assert.equal(wrongRole.status,403);
  const noClient=await rpc('premier_mcp_call',{p_tool:'context'},token({role:'premier_mcp_agent'}));assert.equal(noClient.status,403);
  const tampered=await rpc('premier_mcp_call',{p_tool:'context'},oauth.split('.').slice(0,2).join('.')+'.invalid');assert.equal(tampered.status,401);
  const revoke=await rpc('premier_mcp_connections',{p_action:'disable',p_client_id:client},normal);assert.equal(revoke.data.success,true);
  const disabled=await rpc('premier_mcp_call',{p_tool:'context'},oauth);assert.equal(disabled.data.error,'UNAUTHORIZED');
  const grants=(await db.query("select has_schema_privilege('premier_mcp_agent','auth','USAGE') a,has_table_privilege('premier_mcp_agent','public.products','SELECT') p")).rows[0];assert.deepEqual(grants,{a:false,p:false});
  console.log('PASS signed HTTP: reproduced old 403 without auth schema USAGE; fixed guard allowed context/read, verified party and category create/replay/search and branch capabilities, blocked direct tables, wrong role, absent client, tampered token and revoked link. Normal browser read remained allowed. No grants added.');
} finally { if(rest) rest.kill(); await db.end(); }
