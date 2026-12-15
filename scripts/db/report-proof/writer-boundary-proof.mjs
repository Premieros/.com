import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const ci=process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_REF_NAME==='work/historical-dashboard-read-proof';
let db, admin;
if(ci){
  const {Client}=await import('pg').then(x=>x.default);
  const connect=async database=>{const c=new Client({host:'127.0.0.1',port:55473,user:'fixture_owner',password:'dedicated_test_only',database,ssl:false,statement_timeout:15000});await c.connect();return c;};
  admin=await connect('postgres');
  const res=await admin.query("SELECT current_user AS usr,current_database() AS db,current_setting('server_version_num')::int AS ver");
  assert.deepEqual(res.rows.map(r=>[r.usr,r.db,Math.floor(r.ver/10000)]),[['fixture_owner','postgres',17]]);
  await admin.query('CREATE DATABASE writer_boundary_fixture');
  const c=await connect('writer_boundary_fixture');
  db={exec:c.query.bind(c),query:c.query.bind(c),close:c.end.bind(c)};
} else {
  const {PGlite}=await import('../premier-central-release/node_modules/@electric-sql/pglite/dist/index.js');
  db=new PGlite();
}
const migrations=ci?'../../../supabase/migrations/':'../premier-central-release/supabase/migrations/';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [manual,auto,explicit,blocked,legacy]=[1,2,3,4,5].map(id);
const branch=(b,sql)=>db.query(sql,[b]).then(x=>x.rows[0]);
try{
await db.exec(`
CREATE SCHEMA private; CREATE SCHEMA auth;
CREATE TABLE organizations(id uuid PRIMARY KEY,is_active bool);
CREATE TABLE branches(id uuid PRIMARY KEY,organization_id uuid,is_active bool);
CREATE TABLE branch_settings(branch_id uuid PRIMARY KEY,business_day_mode text,auto_close_shift_at_day_end bool);
CREATE TABLE business_day_state(branch_id uuid PRIMARY KEY,business_date date,started_at timestamptz,updated_at timestamptz DEFAULT now());
CREATE TABLE shifts(id uuid PRIMARY KEY,branch_id uuid,status text,opened_at timestamptz,cashier_id uuid,closed_at timestamptz,expected_amount numeric,actual_amount numeric,difference numeric,notes text);
CREATE TABLE daily_closes(id uuid DEFAULT gen_random_uuid() PRIMARY KEY,branch_id uuid,business_date date,closed_by uuid,closed_at timestamptz DEFAULT now(),status text DEFAULT 'closed',report_snapshot jsonb,UNIQUE(branch_id,business_date));
CREATE TABLE fixture_boundaries(branch uuid PRIMARY KEY,starts timestamptz,ends timestamptz,fail_capture bool DEFAULT false);
CREATE TABLE fixture_sidecar(close_id uuid PRIMARY KEY REFERENCES daily_closes,branch uuid,starts timestamptz,ends timestamptz,stored_total numeric);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${id(40)}'::uuid $$;
CREATE FUNCTION public.is_pos_admin() RETURNS bool LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.can_permission(text) RETURNS bool LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS bool LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public._ensure_business_day_state(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT to_jsonb(s) FROM business_day_state s WHERE s.branch_id=$1 $$;
CREATE FUNCTION public._resolve_business_day_window(uuid,date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('mode','shift_span','has_shifts',true) $$;
CREATE FUNCTION private.business_day_fixed_cutoff(uuid,date) RETURNS timestamptz LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN $2='2026-12-14'::date THEN ends ELSE now()+interval '1 day' END FROM fixture_boundaries WHERE branch=$1 $$;
CREATE FUNCTION private.normalize_day_close_cash(jsonb,uuid) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;
CREATE FUNCTION public._compute_shift_expected_cash(uuid) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 20::numeric $$;
CREATE FUNCTION public._next_unclosed_business_date(uuid,date) RETURNS date LANGUAGE sql STABLE AS $$ SELECT $2 $$;
CREATE FUNCTION public.log_audit_action(uuid,text,text,uuid,jsonb) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION private.close_shift_at_business_day_cutoff(uuid,timestamptz) RETURNS void LANGUAGE sql AS $$ UPDATE shifts SET status='closed',closed_at=$2 WHERE branch_id=$1 AND status='open' $$;
CREATE FUNCTION private.run_due_business_day_closes() RETURNS jsonb LANGUAGE sql AS $$ SELECT '"close_shift_at_business_day_cutoff o.is_active"'::jsonb $$;
CREATE FUNCTION public._build_day_closing_report(uuid,date) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('success',true,'window_start',f.starts,'window_end',CASE WHEN $1='${manual}'::uuid THEN now() ELSE f.ends END,
   'net_sales',20,'shifts',coalesce((SELECT jsonb_agg(jsonb_build_object('shift_id',s.id)) FROM shifts s WHERE s.branch_id=$1),'[]'))
 FROM fixture_boundaries f WHERE f.branch=$1
$$;
CREATE FUNCTION private.fixture_capture() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
   IF EXISTS(SELECT 1 FROM fixture_boundaries f WHERE f.branch=NEW.branch_id AND f.fail_capture) THEN
     RAISE EXCEPTION 'FIXTURE_CAPTURE_REJECTED';
   END IF;
   INSERT INTO fixture_sidecar VALUES(NEW.id,NEW.branch_id,(NEW.report_snapshot->>'window_start')::timestamptz,
      (NEW.report_snapshot->>'window_end')::timestamptz,(NEW.report_snapshot->>'net_sales')::numeric);
   RETURN NEW;
 END $$;
INSERT INTO organizations VALUES ('${id(60)}',true);
INSERT INTO branches VALUES
 ('${manual}','${id(60)}',true),('${auto}','${id(60)}',true),('${explicit}','${id(60)}',true),('${blocked}','${id(60)}',true),('${legacy}','${id(60)}',true);
INSERT INTO branch_settings VALUES ('${manual}','shift_span',false),('${auto}','fixed_time',true),('${explicit}','shift_span',false),
 ('${blocked}','fixed_time',true),('${legacy}','fixed_time',true);
INSERT INTO business_day_state(branch_id,business_date,started_at)
 SELECT id,'2026-12-14',now()-interval '5 hours' FROM branches;
INSERT INTO fixture_boundaries SELECT id,now()-interval '5 hours',
 CASE WHEN id='${manual}' THEN now()+interval '80 minutes' ELSE now()-interval '50 minutes' END,
 id='${blocked}' FROM branches;
INSERT INTO shifts(id,branch_id,status,opened_at,cashier_id) VALUES
 ('${id(71)}','${manual}','open',now()-interval '4 hours','${id(40)}'),
 ('${id(72)}','${auto}','open',now()-interval '4 hours','${id(40)}'),
 ('${id(74)}','${blocked}','open',now()-interval '4 hours','${id(40)}');
INSERT INTO daily_closes(branch_id,business_date,report_snapshot) VALUES ('${legacy}','2026-12-14','{"legacy":true}');
CREATE TRIGGER fixture_close AFTER INSERT ON daily_closes FOR EACH ROW EXECUTE FUNCTION private.fixture_capture();
`);
for(const f of ['20261119130000_closed_day_snapshot_first_reports.sql','20261130160000_manual_day_close_shift_atomic.sql','20261213114300_recover_stale_auto_business_day_close.sql'])
 await db.exec(await readFile(new URL(migrations+f,import.meta.url),'utf8'));
const m=(await branch(manual,'SELECT rollover_business_day($1) AS r')).r;
assert.equal(m.success,true);
assert.deepEqual(await branch(manual,`SELECT s.ends=b.started_at AS actual,
  s.ends<>f.ends AS not_configured_cutoff FROM fixture_sidecar s JOIN business_day_state b ON b.branch_id=s.branch
  JOIN fixture_boundaries f ON f.branch=s.branch WHERE s.branch=$1`),{actual:true,not_configured_cutoff:true});
const e=(await branch(explicit,`SELECT _finalize_day_close($1,'2026-12-14','${id(40)}') AS r`)).r;
assert.equal(e.success,true);
const repeat=(await branch(explicit,`SELECT _finalize_day_close($1,'2026-12-14','${id(40)}') AS r`)).r;
assert.equal(repeat.already_closed,true); assert.equal(repeat.daily_close_id,e.daily_close_id);
const run=(await db.query('SELECT private.run_due_business_day_closes() r')).rows[0].r;
assert.equal(run.closed_count,1);
assert.equal(run.errors[0].branch_id,blocked);
assert.equal(run.errors[0].error,'FIXTURE_CAPTURE_REJECTED');
assert.deepEqual(await branch(auto,`SELECT s.ends=f.ends AND s.ends=d.closed_at AND s.ends=b.started_at AS exact
 FROM fixture_sidecar s JOIN fixture_boundaries f ON f.branch=s.branch JOIN daily_closes d ON d.id=s.close_id
 JOIN business_day_state b ON b.branch_id=s.branch WHERE s.branch=$1`),{exact:true});
assert.deepEqual(await branch(blocked,`SELECT NOT EXISTS(SELECT 1 FROM daily_closes WHERE branch_id=$1)
 AND NOT EXISTS(SELECT 1 FROM fixture_sidecar WHERE branch=$1)
 AND (SELECT business_date FROM business_day_state WHERE branch_id=$1)='2026-12-14'
 AND (SELECT status FROM shifts WHERE branch_id=$1)='open' AS rolled_back`),{rolled_back:true});
assert.deepEqual(await branch(legacy,`SELECT NOT EXISTS(SELECT 1 FROM fixture_sidecar WHERE branch=$1)
 AND (SELECT report_snapshot FROM daily_closes WHERE branch_id=$1)='{"legacy":true}' AS unchanged`),{unchanged:true});
assert.equal((await db.query('SELECT count(*)::int AS n FROM fixture_sidecar')).rows[0].n,3);
console.log('PASS: exact repository close writer bodies; manual actual boundary, scheduled distinct cutoff, explicit retry, failed branch atomic rollback, no legacy recapture');
}finally{await db.close(); if(admin){await admin.query('DROP DATABASE writer_boundary_fixture');await admin.end();}}
