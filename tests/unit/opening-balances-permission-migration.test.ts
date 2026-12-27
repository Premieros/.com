// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const migration = readFileSync('supabase/migrations/20261227052527_opening_balances_permission_split.sql', 'utf8');
const rollback = readFileSync('scripts/db/rollback/20261227052527_opening_balances_permission_split_reverse.sql', 'utf8');
const oldBodies = [...migration.matchAll(/\$previous\$([\s\S]*?)\$previous\$/g)].map(match => match[1]);
const branch = '00000000-0000-0000-0000-000000000001';
const other = '00000000-0000-0000-0000-000000000002';
const view = 'accounting.opening_balances.view', post = 'accounting.opening_balances.post';

it('carries forward rights exactly once, checks permission before setup, and reverses safely in an isolated database', async () => {
  const db = new PGlite();
  try {
    // Fixture only: real PostgreSQL function bodies run against narrow stubs
    // for prerequisite auth/treasury/journal behavior. Native full-schema CI
    // separately checks actual ledger lines and branch grants.
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE public.roles(role text primary key, permissions jsonb not null);
      INSERT INTO public.roles VALUES ('reader','["accounts.view","reports.view"]'),('poster','["accounts.view","accounts.manage"]'),('unrelated','["inventory.view"]');
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT '${branch}'::uuid$$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT $1='${branch}'::uuid$$;
      CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT false$$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT COALESCE((SELECT permissions ? $1 FROM public.roles WHERE role=current_setting('test.role',true)),false)$$;
      CREATE TABLE public.inventory_batches(branch_id uuid,quantity numeric,unit_cost numeric);
      CREATE TABLE public.raw_material_batches(branch_id uuid,quantity numeric,unit_cost numeric);
      INSERT INTO inventory_batches VALUES ('${branch}',12,7),('${other}',99,99);
      INSERT INTO raw_material_batches VALUES ('${branch}',3,5),('${other}',99,99);
      CREATE TABLE public.journal_entries(id uuid DEFAULT gen_random_uuid(),branch_id uuid,reference_type text,entry_number text,entry_date date DEFAULT current_date,created_at timestamptz DEFAULT now(),lines jsonb);
      CREATE TABLE public.test_treasury_setup(branch_id uuid);
      CREATE FUNCTION public.seed_treasury_accounts(uuid) RETURNS void LANGUAGE sql AS $$INSERT INTO public.test_treasury_setup VALUES($1)$$;
      CREATE FUNCTION public._post_journal_entry(uuid,text,uuid,text,text,jsonb) RETURNS void LANGUAGE sql AS $$INSERT INTO public.journal_entries(branch_id,reference_type,entry_number,lines) VALUES($1,$2,$4,$6)$$;
      CREATE FUNCTION public.preview_opening_balances(p_branch_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog','public','pg_temp' AS $function$${oldBodies[0]}$function$;
      CREATE FUNCTION public.seed_opening_balances(p_branch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $function$${oldBodies[1]}$function$;
      REVOKE ALL ON FUNCTION public.preview_opening_balances(uuid) FROM PUBLIC,anon,authenticated,service_role;
      GRANT EXECUTE ON FUNCTION public.preview_opening_balances(uuid) TO authenticated;
      REVOKE ALL ON FUNCTION public.seed_opening_balances(uuid) FROM PUBLIC,anon,authenticated,service_role;
      GRANT EXECUTE ON FUNCTION public.seed_opening_balances(uuid) TO authenticated,service_role;
    `);
    const roles = async () => (await db.query('SELECT role,permissions FROM public.roles ORDER BY role')).rows;
    const metadata = async () => (await db.query(`SELECT proname,prosrc,proacl::text,proconfig,prosecdef,provolatile FROM pg_proc WHERE oid IN ('public.preview_opening_balances(uuid)'::regprocedure,'public.seed_opening_balances(uuid)'::regprocedure) ORDER BY proname`)).rows;
    const initial = await roles(), original = await metadata();
    await db.exec(migration);
    expect(await roles()).toEqual([
      {role:'poster',permissions:['accounts.view','accounts.manage',view,post]},
      {role:'reader',permissions:['accounts.view','reports.view',view]},
      {role:'unrelated',permissions:['inventory.view']},
    ]);
    const withoutBody = ({prosrc, ...rest}: Record<string, unknown>) => { void prosrc; return rest; };
    expect((await metadata()).map(withoutBody)).toEqual(original.map(withoutBody));
    await db.exec(rollback);
    expect(await roles()).toEqual(initial);
    expect(await metadata()).toEqual(original);
    await db.exec(migration);
    await db.exec(`INSERT INTO public.roles VALUES ('later_broad','["accounts.view","accounts.manage"]'),('post_only','["${post}"]')`);
    const as = async (role: string, fn: 'preview_opening_balances'|'seed_opening_balances', b=branch) => {
      await db.query("SELECT set_config('test.role',$1,false)",[role]);
      return (await db.query<{r:unknown}>(`SELECT public.${fn}($1::uuid) r`,[b])).rows[0].r;
    };
    expect(await as('reader','preview_opening_balances')).toMatchObject({success:true,finished:84,raw:15,total:99});
    expect(await as('later_broad','preview_opening_balances')).toMatchObject({success:false,error:'NOT_ALLOWED'});
    for (const role of ['reader','unrelated','later_broad','post_only']) expect(await as(role,'seed_opening_balances')).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect(await as('poster','seed_opening_balances',other)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
    expect((await db.query('SELECT count(*)::int n FROM test_treasury_setup')).rows[0]).toEqual({n:0});
    expect((await db.query('SELECT count(*)::int n FROM journal_entries')).rows[0]).toEqual({n:0});
    expect(await as('poster','seed_opening_balances')).toMatchObject({success:true,finished:84,raw:15,total:99});
    expect(await as('poster','seed_opening_balances')).toMatchObject({success:false,error:'OPENING_ALREADY_EXISTS'});
    expect((await db.query('SELECT count(*)::int n FROM journal_entries')).rows[0]).toEqual({n:1});
    expect(await as('reader','preview_opening_balances')).toMatchObject({success:true,has_opening:true,can_post:false});
    await expect(db.exec(rollback)).rejects.toThrow(/OPENING_BALANCE_ROLLBACK_PERMISSION_REVIEW_REQUIRED/);
  } finally { await db.close(); }
}, 30_000);
