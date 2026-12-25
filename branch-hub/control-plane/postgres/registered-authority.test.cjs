'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {Pool}=require('pg');
const {createPremierRegisteredHubAuthority}=require('../registered-hub-authority.cjs');
const url=new URL(process.env.HUB_TEST_ADMIN_URL||'invalid:');
if(process.env.HUB_REGISTRY_DISPOSABLE_TEST!=='yes'||url.protocol!=='postgres:'||url.hostname!=='127.0.0.1'||
 url.pathname!=='/premier_hub_registry_test'||url.username!=='postgres'||url.search||url.hash)throw Error('DISPOSABLE_LOOPBACK_POSTGRES_REQUIRED');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const org=id(1),otherOrg=id(2),branch=id(3),home=id(4),otherBranch=id(5),owner=id(6),unrelated=id(7),hubId=id(8),fingerprint='a'.repeat(64);
const scope={organizationId:org,branchId:branch,hubId,userId:owner,fingerprint,epoch:1,operation:'refresh'};
test('Registered Hub authority on isolated current-Premier schema fixture',async t=>{
 const admin=new Pool({connectionString:url.toString(),max:2,connectionTimeoutMillis:3000});
 t.after(()=>admin.end());
 const check=(await admin.query("SELECT current_database() db,current_user usr,to_regnamespace('auth') auth,to_regnamespace('premier_hub_authority') existing,to_regclass('public.users') users")).rows[0];
 assert.deepEqual(check,{db:'premier_hub_registry_test',usr:'postgres',auth:null,existing:null,users:null});
 // Synthetic fixture ONLY. The table/column names and predicates were
 // reviewed against live function definitions, not actual user rows.
 await admin.query(`
 CREATE ROLE premier_hub_authority_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
 DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
 END $$;
 CREATE SCHEMA auth;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean NOT NULL DEFAULT false,email text,encrypted_password text);
 CREATE TABLE public.branches(id uuid PRIMARY KEY,organization_id uuid NOT NULL,is_active boolean NOT NULL, name text);
 CREATE TABLE public.users(id uuid PRIMARY KEY,role text NOT NULL,branch_id uuid NOT NULL,is_active boolean NOT NULL, name text);
 CREATE TABLE public.roles(role text PRIMARY KEY,permissions jsonb,is_active boolean NOT NULL);
 CREATE TABLE public.user_branch_access(user_id uuid,branch_id uuid,PRIMARY KEY(user_id,branch_id));
 ALTER TABLE auth.users ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.user_branch_access ENABLE ROW LEVEL SECURITY;
 -- Deliberately permissive pre-existing PUBLIC read policy: the new scoped
 -- RESTRICTIVE policy must still exclude unrelated rows for the reader.
 CREATE POLICY legacy_public_read ON public.user_branch_access FOR SELECT TO PUBLIC USING (true);
 `);
 await admin.query(fs.readFileSync(path.join(__dirname,'../premier-authority/review.sql'),'utf8'));
 const password=crypto.randomBytes(24).toString('hex');
 await admin.query("CREATE ROLE premier_hub_authority_test_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '"+password+"'");
 await admin.query('GRANT premier_hub_authority_reader TO premier_hub_authority_test_login');
 const login=new URL(url);login.username='premier_hub_authority_test_login';login.password=password;
 const pool=new Pool({connectionString:login.toString(),max:2,connectionTimeoutMillis:3000});
 t.after(()=>pool.end());
 await admin.query("INSERT INTO public.branches VALUES($1,$2,true,'Target'),($3,$2,true,'Home'),($4,$5,true,'Other')",[branch,org,home,otherBranch,otherOrg]);
 await admin.query("INSERT INTO public.users VALUES($1,'owner',$2,true,'Owner'),($3,'owner',$4,true,'Unrelated')",[owner,home,unrelated,otherBranch]);
 await admin.query("INSERT INTO auth.users(id,email,encrypted_password) VALUES($1,'fixture@invalid.test','not-real'),($2,'other@invalid.test','not-real')",[owner,unrelated]);
 await admin.query("INSERT INTO public.roles VALUES('owner','[\"pos.view\",\"settings.manage\"]',true),('cashier','[\"pos.view\",\"settings.manage\"]',true),('super_admin','[]',true)");
 await admin.query("INSERT INTO public.user_branch_access VALUES($1,$2),($3,$4)",[owner,otherBranch,unrelated,otherBranch]);
 await admin.query("INSERT INTO premier_hub_authority.approved_hubs VALUES($1,$2,$3,$4,$5,1,true)",[org,branch,hubId,owner,fingerprint]);
 const authorize=createPremierRegisteredHubAuthority({pool,enabled:true});
 await t.test('default disabled; exact scope, active owner, organization membership and both permissions',async()=>{
  assert.equal(await createPremierRegisteredHubAuthority({pool})(scope),false);
  assert.equal(await authorize(scope),true);
  for(const modified of [{organizationId:otherOrg},{branchId:otherBranch},{hubId:id(99)},{userId:unrelated},{fingerprint:'b'.repeat(64)},{epoch:2}])
   assert.equal(await authorize({...scope,...modified}),false);
  await admin.query("UPDATE public.roles SET permissions='[\"settings.manage\"]' WHERE role='owner'");
  assert.equal(await authorize(scope),false);
  await admin.query("UPDATE public.roles SET permissions='[\"pos.view\"]' WHERE role='owner'");
  assert.equal(await authorize(scope),false);
  await admin.query("UPDATE public.roles SET permissions='[\"pos.view\",\"settings.manage\"]' WHERE role='owner'");
  await admin.query("UPDATE public.roles SET is_active=false WHERE role='owner'");
  assert.equal(await authorize(scope),false);
  await admin.query("UPDATE public.roles SET is_active=true WHERE role='owner'");
  assert.equal(await authorize(scope),true);
 });
 await t.test('current branch, user, auth ban/deletion/anonymous and explicit approval change fail closed',async()=>{
  await admin.query('UPDATE public.branches SET is_active=false WHERE id=$1',[branch]);assert.equal(await authorize(scope),false);
  await admin.query('UPDATE public.branches SET is_active=true WHERE id=$1',[branch]);
  await admin.query('UPDATE public.users SET is_active=false WHERE id=$1',[owner]);assert.equal(await authorize(scope),false);
  await admin.query('UPDATE public.users SET is_active=true WHERE id=$1',[owner]);
  await admin.query("UPDATE auth.users SET banned_until=now()+interval '1 day' WHERE id=$1",[owner]);assert.equal(await authorize(scope),false);
  await admin.query('UPDATE auth.users SET banned_until=NULL,deleted_at=now() WHERE id=$1',[owner]);assert.equal(await authorize(scope),false);
  await admin.query('UPDATE auth.users SET deleted_at=NULL,is_anonymous=true WHERE id=$1',[owner]);assert.equal(await authorize(scope),false);
  await admin.query('UPDATE auth.users SET is_anonymous=false WHERE id=$1',[owner]);
  await admin.query('UPDATE premier_hub_authority.approved_hubs SET enabled=false WHERE branch_id=$1',[branch]);assert.equal(await authorize(scope),false);
  await admin.query('UPDATE premier_hub_authority.approved_hubs SET enabled=true WHERE branch_id=$1',[branch]);assert.equal(await authorize(scope),true);
 });
 await t.test('branch access mirrors reviewed owner/home/delegated/super-admin predicates, not supplied claims',async()=>{
  await admin.query('UPDATE public.users SET branch_id=$1 WHERE id=$2',[otherBranch,owner]);
  await admin.query('INSERT INTO public.user_branch_access VALUES($1,$2)',[owner,branch]);
  assert.equal(await authorize(scope),false,'owner cannot cross organization even with explicit grant');
  await admin.query("UPDATE public.users SET role='cashier' WHERE id=$1",[owner]);assert.equal(await authorize(scope),true,'delegated branch access plus both capabilities');
  await admin.query('DELETE FROM public.user_branch_access WHERE user_id=$1 AND branch_id=$2',[owner,branch]);assert.equal(await authorize(scope),false);
  await admin.query("UPDATE public.users SET role='super_admin' WHERE id=$1",[owner]);assert.equal(await authorize(scope),true);
  await admin.query("UPDATE public.users SET role='cashier',branch_id=$1 WHERE id=$2",[branch,owner]);assert.equal(await authorize(scope),true);
 });
 await t.test('reader does not read unrelated rows or sensitive columns, cannot mutate, elevated and aborted requests rejected',async()=>{
  assert.deepEqual((await pool.query('SELECT id FROM public.users')).rows,[{id:owner}]);
  assert.deepEqual((await pool.query('SELECT id FROM auth.users')).rows,[{id:owner}]);
  assert.equal((await pool.query('SELECT branch_id FROM public.user_branch_access')).rows.length,0);
  for(const query of ['SELECT email FROM auth.users','SELECT encrypted_password FROM auth.users','SELECT name FROM public.users',
     "UPDATE public.users SET is_active=true","UPDATE premier_hub_authority.approved_hubs SET enabled=true",
     'DELETE FROM premier_hub_authority.approved_hubs'])await assert.rejects(pool.query(query),e=>e.code==='42501');
  await assert.rejects(createPremierRegisteredHubAuthority({pool:admin,enabled:true})(scope),/PREMIER_REGISTERED_AUTHORITY_UNAVAILABLE/);
  await admin.query("CREATE FUNCTION public.test_unexpected_definer() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path='' AS 'SELECT 1'");
  await assert.rejects(authorize(scope),/PREMIER_REGISTERED_AUTHORITY_UNAVAILABLE/);
  await admin.query('REVOKE EXECUTE ON FUNCTION public.test_unexpected_definer() FROM PUBLIC');
  assert.equal(await authorize(scope),true);
  const c=new AbortController();c.abort();await assert.rejects(authorize(scope,c.signal),/PREMIER_REGISTERED_AUTHORITY_UNAVAILABLE/);
 });
});
