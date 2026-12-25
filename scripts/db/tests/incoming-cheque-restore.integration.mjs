// Post-commit restore rehearsal: synthetic CI data only. The source is the
// discarded PostgreSQL service after signed HTTP and client API disablement.
// Restore into a separate database, never overwrite the source.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash,randomBytes } from 'node:crypto';
import { mkdtempSync,openSync,closeSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const url='postgresql://postgres:postgres@localhost:5432/postgres';
const container=process.env.CHEQUE_CI_POSTGRES_CONTAINER || '';
assert.ok(process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true'
  && process.env.INCOMING_CHEQUE_RESTORE_CI_ONLY==='true' && process.env.SUPABASE_DB_URL===url
  && /^[0-9a-f]{64}$/.test(container),'Disposable GitHub PostgreSQL service required');
const source=new pg.Client({connectionString:url});
const targetName='ci_cheque_restore_'+randomBytes(8).toString('hex');
const targetUrl=new URL(url);targetUrl.pathname='/'+targetName;
const ident=v=>'"'+v.replaceAll('"','""')+'"';
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scalar=async(db,sql,args=[]) => (await db.query(sql,args)).rows[0].result;
const docker=(args,stdio=['ignore','pipe','pipe'])=>{
  const result=spawnSync('docker',['exec',...(stdio[0]==='ignore'?[]:['-i']),container,...args],{stdio,timeout:120000,maxBuffer:2**20});
  assert.ifError(result.error);
  // No SQL data or credentials in debug logs; only command utility/status.
  assert.equal(result.status,0,'Isolated PostgreSQL utility failed: '+args[0]+' (exit '+result.status+')');
  return result.stdout?.toString().trim();
};
let target,dir,created=false;
const scopes="('public','private','auth','extensions')";
async function snapshot(db){
  const relationList=(await db.query(`select n.nspname schema,c.relname name,c.relkind kind from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ${scopes} and c.relkind in ('r','p','S') order by 1,2`)).rows;
  const rows=[];
  for(const {schema,name,kind} of relationList){
    const path=ident(schema)+'.'+ident(name);
    const row=kind==='S'
      ?await scalar(db,`select jsonb_build_object('last_value',last_value::text,'is_called',is_called) result from ${path}`)
      :await scalar(db,`select jsonb_build_object('count',count(*),'digest',md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by to_jsonb(t)::text),''))) result from only ${path} t`);
    rows.push({schema,name,kind,...row});
  }
  // No OID comparisons across databases. Catalog names, definitions, sorted
  // ACL strings, ownership, policy predicates, trigger state and indexes.
  const catalog=await scalar(db,`select jsonb_build_object(
    'functions',(select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'signature',p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
      'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(p.proowner),'acl',(select array_agg(x::text order by x::text) from unnest(p.proacl) x))
      order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),'[]'::jsonb)
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ${scopes} and p.prokind in ('f','p')),
    'relations',(select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'name',c.relname,'kind',c.relkind,'owner',pg_get_userbyid(c.relowner),
      'acl',(select array_agg(x::text order by x::text) from unnest(coalesce(c.relacl,acldefault(case when c.relkind='S' then 's'::"char" else 'r'::"char" end,c.relowner))) x),'rls',c.relrowsecurity,'force',c.relforcerowsecurity,
      'view',case when c.relkind in ('v','m') then pg_get_viewdef(c.oid) end) order by n.nspname,c.relname),'[]'::jsonb)
      from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ${scopes} and c.relkind in ('r','p','v','m','S')),
    'policies',(select coalesce(jsonb_agg(to_jsonb(p) order by p.schemaname,p.tablename,p.policyname),'[]'::jsonb) from pg_policies p where p.schemaname in ${scopes}),
    'triggers',(select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'table',c.relname,'name',t.tgname,'definition',pg_get_triggerdef(t.oid),'enabled',t.tgenabled) order by n.nspname,c.relname,t.tgname),'[]'::jsonb)
      from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname in ${scopes} and not t.tgisinternal),
    'constraints',(select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'table',r.relname,'name',c.conname,'definition',pg_get_constraintdef(c.oid),'validated',c.convalidated) order by n.nspname,r.relname,c.conname),'[]'::jsonb)
      from pg_constraint c join pg_namespace n on n.oid=c.connamespace left join pg_class r on r.oid=c.conrelid where n.nspname in ${scopes}),
    'indexes',(select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'name',c.relname,'definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready) order by n.nspname,c.relname),'[]'::jsonb)
      from pg_index i join pg_class c on c.oid=i.indexrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname in ${scopes})) result`);
  return {rows,catalog};
}
async function checkFinancialEvidence(db){
  const fixture=(await db.query(`select a.operation_id,a.actor_id,a.branch_id,a.instrument_id,a.outcome,i.party_id,i.document_id
    from private.finance_incoming_cheque_attempts a join private.finance_instruments i on i.id=a.instrument_id
    join public.branches b on b.id=a.branch_id where b.name='CI cheque HTTP' and a.action='receive' and a.outcome->>'status'='posted'`)).rows;
  assert.equal(fixture.length,1,'missing committed HTTP fixture');
  const f=fixture[0], journal=f.outcome.journal_id;
  assert.equal(await scalar(db,"select count(*)::int result from public.journal_entries where id=$1 and reference_id=$2 and reference_type='finance_instrument_recognition' and posting_status='POSTED'",[journal,f.instrument_id]),1);
  const lines=await scalar(db,'select jsonb_build_object(\'debit\',sum(debit),\'credit\',sum(credit),\'lines\',count(*)) result from public.journal_entry_lines where journal_entry_id=$1',[journal]);
  assert.equal(Number(lines.debit),25);assert.equal(Number(lines.credit),25);assert.equal(Number(lines.lines),2);
  assert.equal(Number(await scalar(db,'select paid_amount result from public.sales where id=$1',[f.document_id])),0);
  const count=await scalar(db,'select count(*)::int result from private.finance_incoming_cheque_attempts where operation_id=$1',[f.operation_id]);assert.equal(count,1);
  assert.equal(await scalar(db,"select has_function_privilege('authenticated','public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb)','EXECUTE') result"),false);
  await db.query('BEGIN');
  try {
    await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:f.actor_id,role:'authenticated'})]);
    await db.query('SET LOCAL ROLE authenticated');
    const ar=await scalar(db,'select public.get_ar_aging($1,current_date) result',[f.branch_id]);
    const summary=await scalar(db,'select public.get_aging_summary($1,current_date) result',[f.branch_id]);
    assert.equal(Number(ar.find(r=>r.customer_id===f.party_id).open_amount),75);
    assert.equal(Number(summary.ar_open),75);
    return {journal,lines,ar,summary,count,operation:f.operation_id};
  } finally {await db.query('ROLLBACK');}
}
await source.connect();
try {
  assert.equal(await scalar(source,'select auth.is_ci_stub() result'),true);
  const sys=await scalar(source,'select system_identifier::text result from pg_control_system()');
  assert.equal(docker(['psql','-X','-U','postgres','-d','postgres','-Atc','select system_identifier::text from pg_control_system()']),sys,'service container and source mismatch');
  await source.query("SET TIME ZONE 'Africa/Cairo'");
  const expected=await snapshot(source), expectedFinancial=await checkFinancialEvidence(source);
  dir=mkdtempSync(join(tmpdir(),'cheque-ci-restore-'));
  const path=join(dir,'synthetic.dump');
  let fd=openSync(path,'wx',0o600);
  try {docker(['pg_dump','-U','postgres','-d','postgres','-Fc'],['ignore',fd,'pipe']);} finally{closeSync(fd);}
  assert.ok(statSync(path).size>0,'empty logical backup');
  await source.query('create database '+ident(targetName)+' template template0');
  created=true;
  fd=openSync(path,'r');
  try {docker(['pg_restore','-U','postgres','-d',targetName,'--exit-on-error','--single-transaction'],[fd,'ignore','pipe']);} finally{closeSync(fd);}
  target=new pg.Client({connectionString:targetUrl.toString()});await target.connect();
  await target.query("SET TIME ZONE 'Africa/Cairo'");
  assert.equal(await scalar(target,'select current_database() result'),targetName);
  const restored=await snapshot(target);
  assert.equal(digest(restored.rows),digest(expected.rows),'restored table/sequence data differs');
  // Compare each metadata family separately so a failure is actionable
  // without printing large definitions or financial values.
  for(const k of Object.keys(expected.catalog)){
    if(digest(restored.catalog[k])!==digest(expected.catalog[k])){
      // Diagnostic metadata only: distinguish missing/changed objects and
      // effective ACL differences. No row data or SQL function bodies logged.
      const key=o=>[o.schema??o.schemaname,o.table??o.tablename,o.name??o.signature??o.policyname].join('.');
      const before=new Map(expected.catalog[k].map(o=>[key(o),o]));
      const after=new Map(restored.catalog[k].map(o=>[key(o),o]));
      const differences=[];
      for(const name of new Set([...before.keys(),...after.keys()])){
        const a=before.get(name),b=after.get(name);
        if(!a||!b){differences.push({name,missing:!b,extra:!a});continue;}
        const fields=Object.keys(a).filter(f=>digest(a[f]??null)!==digest(b[f]??null));
        if(fields.length)differences.push({name,fields,...(fields.includes('acl')?{expectedAcl:a.acl,restoredAcl:b.acl}:{})});
      }
      console.error('Restored catalog discrepancy:',JSON.stringify({family:k,examples:differences.slice(0,12),total:differences.length,orderOnly:differences.length===0}));
    }
    assert.equal(digest(restored.catalog[k]),digest(expected.catalog[k]),'restored catalog differs: '+k);
  }
  assert.deepEqual(await checkFinancialEvidence(target),expectedFinancial);
  assert.equal(digest((await snapshot(source)).rows),digest(expected.rows),'source changed during restore');
  console.log('PASS post-commit synthetic pg_dump/pg_restore: separate database, exact table and sequence hashes, catalog/ACL/RLS/triggers and posted cheque/AR evidence preserved. Source unchanged; no hosted backup accessed.');
} finally{
  if(target)await target.end();
  if(created)await source.query('drop database '+ident(targetName));
  if(dir)rmSync(dir,{recursive:true,force:true});
  await source.end();
}
