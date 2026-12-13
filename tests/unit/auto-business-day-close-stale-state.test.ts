// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const source = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, 'utf8');
const extract = (sql: string, start: string, end: string) => sql.slice(sql.indexOf(start), sql.indexOf(end)).trim();
const baseline = source('20261111090000_premier_branch_cutoff_shift_handoff');
const patch = source('20261213114300_recover_stale_auto_business_day_close');
const db = new PGlite();
const branch = '00000000-0000-4000-8000-000000000021';
const otherBranch = '00000000-0000-4000-8000-000000000022';
const stateSql = `SELECT business_date::text AS day,
  started_at=private.business_day_fixed_cutoff(branch_id,business_date-1) AS exact_cutoff
  FROM public.business_day_state WHERE branch_id=$1`;
const closesSql = `SELECT id,business_date::text,closed_at::text,closed_by,report_snapshot
  FROM public.daily_closes WHERE branch_id=$1 ORDER BY business_date`;
let due: string;

beforeAll(async () => {
  await db.exec(`
    CREATE SCHEMA private;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY,is_active boolean NOT NULL);
    CREATE TABLE public.branches(id uuid PRIMARY KEY,organization_id uuid NOT NULL,is_active boolean NOT NULL);
    CREATE TABLE public.branch_settings(
      branch_id uuid PRIMARY KEY,business_day_mode text,business_day_start time,
      business_day_end time,auto_close_shift_at_day_end boolean
    );
    CREATE TABLE public.business_day_state(
      branch_id uuid PRIMARY KEY,business_date date,started_at timestamptz,updated_at timestamptz
    );
    CREATE TABLE public.daily_closes(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),branch_id uuid,business_date date,status text,
      closed_at timestamptz,closed_by uuid,report_snapshot jsonb, UNIQUE(branch_id,business_date)
    );
    CREATE TABLE public.shifts(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),branch_id uuid,status text,
      opened_at timestamptz,closed_at timestamptz,expected_amount numeric,actual_amount numeric,
      difference numeric,notes text
    );
    CREATE TABLE public.shift_operations(shift_id uuid,created_at timestamptz);
    CREATE FUNCTION public._compute_shift_expected_cash(uuid) RETURNS numeric LANGUAGE sql AS
      'SELECT 42.35::numeric';
    CREATE FUNCTION public._build_day_closing_report(branch_id uuid,day date) RETURNS jsonb
      LANGUAGE plpgsql AS $$ BEGIN
        IF current_setting('test.fail_report_date',true)=day::text THEN
          RAISE EXCEPTION 'FIXTURE_REPORT_FAILURE';
        END IF;
        RETURN jsonb_build_object('branch',branch_id,'day',day);
      END; $$;
    CREATE FUNCTION private.normalize_day_close_cash(jsonb,uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT $1';
  `);
  const first = source('20260927095000_auto_business_day_close');
  await db.exec(first.slice(first.indexOf('CREATE OR REPLACE FUNCTION'), first.indexOf('DO $do$')));
  await db.exec(extract(source('20260921233000_business_day_rollover_owner_reporting'),
    'CREATE OR REPLACE FUNCTION public._next_unclosed_business_date(',
    'CREATE OR REPLACE FUNCTION public.get_current_business_day('));
  // Install the exact main worker and its real shift helper. Snapshot building
  // and expected cash are the only financial internals replaced by sentinels.
  await db.exec(extract(baseline,'CREATE OR REPLACE FUNCTION private.close_shift_at_business_day_cutoff(',
    'CREATE OR REPLACE FUNCTION public.try_auto_close_branch_shift('));
  await db.exec(baseline.slice(baseline.indexOf('CREATE OR REPLACE FUNCTION private.run_due_business_day_closes()'),
    baseline.indexOf('-- Keep cron activation')));
  await db.exec(patch);
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    TRUNCATE organizations,branches,branch_settings,business_day_state,daily_closes,shifts,shift_operations;
    SELECT set_config('test.fail_report_date','',false);
    INSERT INTO organizations VALUES ('00000000-0000-4000-8000-000000000011',true),
      ('00000000-0000-4000-8000-000000000012',false);
    INSERT INTO branches VALUES ('${branch}','00000000-0000-4000-8000-000000000011',true),
      ('${otherBranch}','00000000-0000-4000-8000-000000000012',true);
    INSERT INTO branch_settings VALUES ('${branch}','fixed_time','08:00','03:00',false),
      ('${otherBranch}','fixed_time','08:00','03:00',true);
  `);
  const r = await db.query<{day:string}>(`SELECT max(t::date)::text AS day
    FROM generate_series((now() AT TIME ZONE 'Africa/Cairo')::date-3,
                         (now() AT TIME ZONE 'Africa/Cairo')::date,interval '1 day') t
    WHERE private.business_day_fixed_cutoff($1,t::date)<=now()`,[branch]);
  due = r.rows[0].day;
});

afterAll(async () => { await db.close(); });

async function setState(offset: number, target = branch) {
  await db.query(`INSERT INTO business_day_state VALUES
    ($1,$2::date+$3::int,private.business_day_fixed_cutoff($1,$2::date+$3::int-1),now())`,
  [target,due,offset]);
}
async function seal(offset: number, target = branch) {
  await db.query(`INSERT INTO daily_closes(branch_id,business_date,status,closed_at,closed_by,report_snapshot)
    VALUES ($1,$2::date+$3::int,'closed',private.business_day_fixed_cutoff($1,$2::date+$3::int)-interval '30 minutes',
      '00000000-0000-4000-8000-000000000099','{"immutable":true}')`,[target,due,offset]);
}
async function run() {
  return (await db.query<{ result: { success: boolean; closed_count: number; closed: unknown[]; errors: Array<{ error: string }> } }>(
    'SELECT private.run_due_business_day_closes() AS result')).rows[0].result;
}
async function addShift(offset: number, target = branch) {
  await db.query(`INSERT INTO shifts(branch_id,status,opened_at,actual_amount,difference,notes)
    VALUES ($1,'open',private.business_day_fixed_cutoff($1,$2::date+$3::int)-interval '90 minutes',10,2,'fixture')`,
  [target,due,offset]);
}

describe('Premier automatic day-close stale state', () => {
  it('reproduces the stuck baseline, then catches up exactly once without replacing the sealed snapshot', async () => {
    await setState(-1);
    await seal(-1);
    const original = (await db.query(closesSql,[branch])).rows[0];

    await db.exec(baseline.slice(baseline.indexOf('CREATE OR REPLACE FUNCTION private.run_due_business_day_closes()'),
      baseline.indexOf('-- Keep cron activation')));
    try {
      expect(await run()).toMatchObject({success:true,closed_count:0});
      expect((await db.query(closesSql,[branch])).rows).toEqual([original]);
    } finally {
      await db.exec(patch);
    }

    expect(await run()).toMatchObject({success:true,closed_count:1,closed:[{
      branch_id:branch,business_date:due,daily_close_id:expect.any(String),
    }]});
    const state = (await db.query(stateSql,[branch])).rows[0];
    expect(state).toMatchObject({exact_cutoff:true});
    const snapshots = (await db.query(closesSql,[branch])).rows;
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]).toEqual(original);
    expect(snapshots[1]).toMatchObject({business_date:due,closed_by:null});
    const time = (await db.query<{valid:boolean}>(`SELECT closed_at=private.business_day_fixed_cutoff($1,$2)
      AS valid FROM daily_closes WHERE branch_id=$1 AND business_date=$2`,[branch,due])).rows[0];
    expect(time.valid).toBe(true);
    expect(await run()).toMatchObject({success:true,closed_count:0});
    expect((await db.query(closesSql,[branch])).rows).toEqual(snapshots);
  });

  it('leaves not-yet-due sealed states untouched, and never skips a future sealed date', async () => {
    await setState(0);
    await seal(1);
    expect(await run()).toMatchObject({success:true,closed_count:1});
    const state = (await db.query(stateSql,[branch])).rows[0];
    expect(state).toMatchObject({exact_cutoff:true});
    expect((await db.query<{held:boolean}>(`SELECT business_date=$2::date+1 AS held
      FROM business_day_state WHERE branch_id=$1`,[branch,due])).rows[0].held).toBe(true);
    expect(await run()).toMatchObject({success:true,closed_count:0});
    expect((await db.query(stateSql,[branch])).rows[0]).toEqual(state);
  });

  it('advances multiple sealed dates without altering a past shift or an inactive organization', async () => {
    await setState(-1);
    await seal(-1);
    await seal(0);
    await addShift(-2);
    await setState(-1,otherBranch);
    await seal(-1,otherBranch);
    const shift = (await db.query('SELECT * FROM shifts')).rows;
    const allCloses = (await db.query('SELECT * FROM daily_closes ORDER BY id')).rows;
    const otherState = (await db.query(stateSql,[otherBranch])).rows;
    expect(await run()).toMatchObject({success:true,closed_count:0});
    expect((await db.query<{advanced:boolean}>(`SELECT business_date=$2::date+1 AS advanced
      FROM business_day_state WHERE branch_id=$1`,[branch,due])).rows[0].advanced).toBe(true);
    expect((await db.query('SELECT * FROM shifts')).rows).toEqual(shift);
    expect((await db.query('SELECT * FROM daily_closes ORDER BY id')).rows).toEqual(allCloses);
    expect((await db.query(stateSql,[otherBranch])).rows).toEqual(otherState);
  });

  it('keeps the existing Premier shift requirement and actual-cash semantics for a new close', async () => {
    await setState(0);
    await addShift(0);
    const original = (await db.query(stateSql,[branch])).rows;
    expect(await run()).toMatchObject({success:false,closed_count:0,errors:[{
      error:'SHIFT_CLOSE_REQUIRED_BY_BRANCH_SETTINGS',
    }]});
    expect((await db.query(stateSql,[branch])).rows).toEqual(original);
    await db.query('UPDATE branch_settings SET auto_close_shift_at_day_end=true WHERE branch_id=$1',[branch]);
    expect(await run()).toMatchObject({success:true,closed_count:1});
    const r = await db.query(`SELECT status,expected_amount::text,actual_amount,difference,
      closed_at=private.business_day_fixed_cutoff($1,$2) AS exact_cutoff FROM shifts`,[branch,due]);
    expect(r.rows).toEqual([{status:'closed',expected_amount:'42.35',actual_amount:null,difference:null,exact_cutoff:true}]);
  });

  it('rolls a branch back on report failure and does not count rolled-back catch-up snapshots', async () => {
    await setState(-2);
    await seal(-2);
    const state = (await db.query(stateSql,[branch])).rows;
    const closes = (await db.query(closesSql,[branch])).rows;
    await db.query("SELECT set_config('test.fail_report_date',$1,false)",[due]);
    expect(await run()).toMatchObject({success:false,closed_count:0,closed:[],errors:[{error:'FIXTURE_REPORT_FAILURE'}]});
    expect((await db.query(stateSql,[branch])).rows).toEqual(state);
    expect((await db.query(closesSql,[branch])).rows).toEqual(closes);
  });

  it('preserves the worker execution grant boundary', async () => {
    const r = await db.query(`SELECT
      has_function_privilege('anon','private.run_due_business_day_closes()','EXECUTE') AS anon,
      has_function_privilege('authenticated','private.run_due_business_day_closes()','EXECUTE') AS authenticated,
      has_function_privilege('service_role','private.run_due_business_day_closes()','EXECUTE') AS service_role`);
    expect(r.rows[0]).toEqual({anon:false,authenticated:false,service_role:true});
  });
});
