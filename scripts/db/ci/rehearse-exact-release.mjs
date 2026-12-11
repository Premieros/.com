import fs from 'node:fs';import {fileURLToPath} from 'node:url';import pg from 'pg';import assert from 'node:assert/strict';
const d=fileURLToPath(new URL('../release-review/', import.meta.url)), load=n=>fs.readFileSync(d+'/'+n+'.sql','utf8');
const connectionString=process.env.SUPABASE_DB_URL;
assert(connectionString && ['127.0.0.1','localhost','[::1]'].includes(new URL(connectionString).hostname) && process.env.CI==='true','CI loopback only');
assert(process.env.ERP_SNAPSHOT,'Provide a disposable snapshot destination');
const c=new pg.Client({connectionString});await c.connect();
const q=(...a)=>c.query(...a), dir=process.argv[2], order=['006','003','002','004','005'];
const catalog=async()=> {
const f="select p.oid::regprocedure::text signature, md5(pg_get_functiondef(p.oid)) definition,p.proacl::text acl from pg_proc p where proname in ('admin_data_delete_section','admin_data_seed_all','add_inventory_batch','adjust_stock','adjust_raw_stock','process_purchase_return','_process_refund_single_core','_raw_add','_raw_remove_fifo','consume_kitchen_raw_without_fifo_v1') order by signature";
const a="select n.nspname,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','p','v','m','f') order by 1,2";
const b="select schemaname,tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname in ('public','private') order by 1,2,3";
const idx="select to_regclass('public.erp006_inventory_unit_recipes_raw_idx')::text name";
const result=[]; for (const s of [f,a,b,idx]) result.push((await q(s)).rows); return result;
};
try {
assert(['forward','reverse'].includes(dir),'Specify forward or reverse');
assert.equal((await q('select auth.is_ci_stub() ok')).rows[0].ok,true);
if(dir==='forward'){
 await q(fs.readFileSync(new URL('../../../supabase/ci/erp004_hosted_kitchen_fixture.sql',import.meta.url),'utf8'));
 const signature='public._raw_remove_fifo(uuid,uuid,uuid,numeric,text,text,uuid,text,uuid,boolean)';
 // Supabase stored this one writer body with CRLF; Git's SQL replay uses LF.
 const baseline=(await q("select pg_get_functiondef($1::regprocedure) def, md5(pg_get_functiondef($1::regprocedure)) hash",[signature])).rows[0];
 if(baseline.hash!=='876ac3c5709b589437a23bfeb4a0a7e1'){
   const match=baseline.def.match(/^(.*?AS \$function\$)([\s\S]*)(\$function\$\n)$/s);
   assert(match,'Expected canonical dollar quoting');
   const body=match[2].replaceAll('\r\n','\n').replaceAll('\n','\r\n');
   const captured=match[1]+body+match[3];
   const exact=(await q("select md5($1) hash",[captured])).rows[0].hash;
   assert.equal(exact,'876ac3c5709b589437a23bfeb4a0a7e1','Only exact line-ending normalization is allowed');
   await q(captured+';');
 }
 // Canonical replay does not reproduce Supabase platform default direct grants.
 // Normalize only the disposable catalog to the observed exact 322-grant fixture.
 const acl=load('erp003_forward').split('DO $verify_and_modify$')[0];
 const matrix=[...acl.matchAll(/\('([a-z0-9_]+)','(REFERENCES|TRIGGER|TRUNCATE)'\)/g)];
 assert.equal(matrix.length,322);
 const rels=(await q("select relname from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','m','f')")).rows;
 const ident=n=>'"'+n.replaceAll('"','""')+'"';
 for(const {relname} of rels) await q(`revoke references, trigger, truncate on table public.${ident(relname)} from public, anon, authenticated`);
 for(const [,rel,priv] of matrix) await q(`grant ${priv} on table public.${ident(rel)} to authenticated`);
 fs.writeFileSync(process.env.ERP_SNAPSHOT,JSON.stringify(await catalog()));
}
await q('BEGIN');
try{for(const n of dir==='forward'?order:[...order].reverse()){console.log('ERP'+n,dir);await q(load('erp'+n+'_'+dir));}await q('COMMIT')}catch(e){await q('ROLLBACK');throw e}
if(dir==='reverse'){
 assert.deepEqual(await catalog(),JSON.parse(fs.readFileSync(process.env.ERP_SNAPSHOT)));
 console.log('Restored exact routine hashes, effective catalog ACL snapshot, policies and index state.');
}
}finally{await c.end()}
