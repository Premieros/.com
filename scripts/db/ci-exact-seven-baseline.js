// Reproduce the approved hosted baseline only for the historical migration
// on disposable CI PostgreSQL. Never normalize or reapply that SQL on hosted DBs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { assertCiReplayOnly } from './ci-migration-compat.js';

export async function stageExactSevenCiBaseline(client, { databaseUrl, env, originalSql }) {
  assertCiReplayOnly({ env, databaseUrl });
  const bytes = Buffer.from(originalSql, 'utf8');
  const blobSha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(blobSha, 'c9279c4947ba144cd4a0e98dfec45b246e328139', 'Expected exact historical release SQL');
  const q = (...args) => client.query(...args);
  assert.equal((await q('select auth.is_ci_stub() ok')).rows[0]?.ok, true, 'Disposable auth stub is required');
 await q(readFileSync(new URL('../../supabase/ci/erp004_hosted_kitchen_fixture.sql',import.meta.url),'utf8'));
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
 const acl=readFileSync(new URL('./release-review/erp003_forward.sql',import.meta.url),'utf8').split('DO $verify_and_modify$')[0];
 const matrix=[...acl.matchAll(/\('([a-z0-9_]+)','(REFERENCES|TRIGGER|TRUNCATE)'\)/g)];
 assert.equal(matrix.length,322);
 const rels=(await q("select relname from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','m','f')")).rows;
 const ident=n=>'"'+n.replaceAll('"','""')+'"';
 for(const {relname} of rels) await q(`revoke references, trigger, truncate on table public.${ident(relname)} from public, anon, authenticated`);
 for(const [,rel,priv] of matrix) await q(`grant ${priv} on table public.${ident(rel)} to authenticated`);
}
