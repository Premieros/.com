// Rehearsal only. Start a new disposable PostgreSQL 17 instance on loopback; never use production credentials.
const fs=require('node:fs'), assert=require('node:assert/strict');
const { Client }=require('pg');
const read=k=>fs.readFileSync(__dirname+'/erp003_'+k+'.sql','utf8');
const forward=read('forward'), reverse=read('reverse');
const matrix=s=>Array.from(s.split("DO $verify_and_modify$")[0].matchAll(/\('([a-z0-9_]+)','(REFERENCES|TRIGGER|TRUNCATE)'\)/g),m=>[m[1],m[2]]);
const rows=matrix(forward), names=[...new Set(rows.map(([n])=>n))];
assert.equal(rows.length,322); assert.equal(names.length,109); assert.deepEqual(rows,matrix(reverse));
const c=new Client({host:'127.0.0.1',port:56423,database:'erp003_rehearsal',user:'postgres',password:'postgres'});
const privateTables=['financial_visibility_settings','pos_partial_transfer_context','pos_partial_transfer_control'];
const q=(...a)=>c.query(...a);
async function run(s){await q('begin');try{await q(s);await q('commit')}catch(e){await q('rollback');throw e}}
async function snapshot(){
  return (await q("select n.nspname,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','v') order by 1,2")).rows;
}
async function oldPrivilegeCount(){
 return +(await q("select count(*) as n from pg_class c cross join unnest(array['TRUNCATE','TRIGGER','REFERENCES']) p where c.relnamespace='public'::regnamespace and has_table_privilege('authenticated',c.oid,p)")).rows[0].n;
}
(async()=>{await c.connect(); try {
 const setup = (await q("select current_database() db, current_setting('server_version_num')::int version, (select count(*)::int from pg_class where relnamespace='public'::regnamespace) objects, to_regnamespace('private') is null fresh")).rows[0];
 assert.equal(setup.db,'erp003_rehearsal');
 assert(setup.version >= 170000 && setup.version < 180000, 'Use PostgreSQL 17');
 assert.equal(setup.objects,0); assert.equal(setup.fresh,true);
 console.log('PostgreSQL', (await q('show server_version')).rows[0].server_version);
 await q('create role anon; create role authenticated; create schema private');
 for(const n of names){await q(`create table public."${n}" (id integer primary key)`)}
 for(const [n,p] of rows){await q(`grant ${p} on public."${n}" to authenticated`)}
 for(const n of privateTables){await q(`create table private."${n}" (id integer)`)}
 const n=rows[0][0]; const p=rows[0][1];
 await q(`grant select,insert on public."${n}" to authenticated; insert into public."${n}" values (1)`);
 const initial=await snapshot(); assert.equal(await oldPrivilegeCount(),322);
 await assert.rejects(()=>run(reverse),/ERP003_PRIVATE_RLS_METADATA_DRIFT/);
 await q(`revoke ${p} on public."${n}" from authenticated`);
 const drift=await snapshot();
 await assert.rejects(()=>run(forward),/ERP003_CLIENT_GRANT_DRIFT/); assert.deepEqual(await snapshot(),drift);
 await q(`grant ${p} on public."${n}" to authenticated; grant references (id) on public."${n}" to public`);
 await assert.rejects(()=>run(forward),/ERP003_CLIENT_GRANT_DRIFT/);
 await q(`revoke references (id) on public."${n}" from public`);
 await run(forward);
 assert.equal(await oldPrivilegeCount(),0);
 const after=await snapshot(); assert(after.filter(x=>x.nspname==='private').every(x=>x.relrowsecurity));
 await q('begin; set local role authenticated');
 try { assert.equal((await q(`select * from public."${n}"`)).rows[0].id,1); await q(`insert into public."${n}" values (2)`); } finally { await q('rollback') }
 await assert.rejects(()=>run(forward),/ERP003_PRIVATE_RLS_METADATA_DRIFT/);
 assert.deepEqual(await snapshot(),after);
 await run(reverse);
 assert.equal(await oldPrivilegeCount(),322);
 assert.deepEqual(await snapshot(),initial);
 console.log('PASS: 109 relation fixture, 322 grants revoked/restored, 3 private RLS flags toggled/reversed, representative SELECT/INSERT preserved; wrong-state, repeated forward, and both drift checks rejected; catalog snapshot identical after reversal.');
} finally {await c.end()}})().catch(e=>{console.error(e);process.exitCode=1});
