import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname) && process.env.CI==='true');

(disposable ? describe : describe.skip)('ERP-003 client least privilege candidate (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('removes client SQL capabilities, preserves row DML and server grants, enables internal RLS',async()=>{
  await db.query('BEGIN');
  try{
   // Only a synthetic table is used for actual TRUNCATE denial testing.
   await db.query('CREATE TABLE public.erp003_ci_privilege_fixture (id integer primary key)');
   await db.query('INSERT INTO public.erp003_ci_privilege_fixture VALUES (1)');
   await db.query('GRANT SELECT, TRUNCATE, TRIGGER, REFERENCES ON public.erp003_ci_privilege_fixture TO authenticated');
   const rowPrivileges=`select n.nspname,c.relname,r.role,p.priv,
     has_table_privilege(r.role,c.oid,p.priv) allowed
     from pg_class c join pg_namespace n on n.oid=c.relnamespace
     cross join (values ('anon'),('authenticated'),('service_role'),('postgres')) r(role)
     cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) p(priv)
     where n.nspname in ('public','private','qr_private') and c.relkind in ('r','p','v','m')
     order by 1,2,3,4`;
   const serverPrivileges=`select n.nspname,c.relname,r.role,p.priv,
     has_table_privilege(r.role,c.oid,p.priv) allowed
     from pg_class c join pg_namespace n on n.oid=c.relnamespace
     cross join (values ('service_role'),('postgres')) r(role)
     cross join (values ('TRUNCATE'),('TRIGGER'),('REFERENCES')) p(priv)
     where n.nspname='public' and c.relkind in ('r','p','v','m')
     order by 1,2,3,4`;
   const columnDml=`select n.nspname,c.relname,a.attname,r.role,p.priv,
     has_column_privilege(r.role,c.oid,a.attnum,p.priv) allowed
     from pg_class c join pg_namespace n on n.oid=c.relnamespace
     join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
     cross join (values ('anon'),('authenticated')) r(role)
     cross join (values ('SELECT'),('INSERT'),('UPDATE')) p(priv)
     where n.nspname='public' and c.relkind in ('r','p','v','m')
     order by 1,2,3,4,5`;
   const beforeRows=(await db.query(rowPrivileges)).rows;
   const beforeServer=(await db.query(serverPrivileges)).rows;
   const beforeColumns=(await db.query(columnDml)).rows;
   await db.query(readFileSync(new URL('../../scripts/db/candidates/erp003_client_least_privilege_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
   expect((await db.query(rowPrivileges)).rows).toEqual(beforeRows);
   expect((await db.query(serverPrivileges)).rows).toEqual(beforeServer);
   expect((await db.query(columnDml)).rows).toEqual(beforeColumns);
   const remaining=(await db.query(`select c.relname,r.role,p.priv from pg_class c
     join pg_namespace n on n.oid=c.relnamespace
     cross join (values ('anon'),('authenticated')) r(role)
     cross join (values ('TRUNCATE'),('TRIGGER'),('REFERENCES')) p(priv)
     where n.nspname='public' and c.relkind in ('r','p','v','m')
     and has_table_privilege(r.role,c.oid,p.priv)`)).rows;
   expect(remaining).toEqual([]);
   const internal=(await db.query(`select c.relname,c.relrowsecurity,c.relforcerowsecurity,
     has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') auth_grant,
     has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') anon_grant
     from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private'
     and c.relname in ('financial_visibility_settings','pos_partial_transfer_context','pos_partial_transfer_control') order by 1`)).rows;
   expect(internal).toHaveLength(3);
   for(const row of internal)expect(row).toMatchObject({relrowsecurity:true,relforcerowsecurity:false,auth_grant:false,anon_grant:false});
   await db.query('SET LOCAL ROLE authenticated');
   expect((await db.query('SELECT count(*)::int AS n FROM public.erp003_ci_privilege_fixture')).rows[0].n).toBe(1);
   await db.query('SAVEPOINT denied_truncate');
   await expect(db.query('TRUNCATE public.erp003_ci_privilege_fixture')).rejects.toMatchObject({code:'42501'});
   await db.query('ROLLBACK TO SAVEPOINT denied_truncate');
   await db.query('RESET ROLE');
   expect((await db.query('SELECT count(*)::int AS n FROM public.erp003_ci_privilege_fixture')).rows[0].n).toBe(1);
  }finally{await db.query('ROLLBACK')}
 });
});
