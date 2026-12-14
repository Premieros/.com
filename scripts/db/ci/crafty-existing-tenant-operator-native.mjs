import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { renderCraftyDemoCommit } from '../release-review/render-crafty-demo-commit.mjs';

const url = process.env.SUPABASE_DB_URL;
assert.equal(process.env.CRAFTY_OPERATOR_DISPOSABLE_CI, 'true');
assert.ok(url && ['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname));
const db = new pg.Client({ connectionString:url });
const standby = new pg.Client({ connectionString:url });
const id = randomUUID;
const org = id(), branch = id(), otherOrg = id(), other = id(), owner = id(), foreignManager = id();
const slug = 'crafty-native-' + org;
const tag = 'CRAFTY-DEMO-v1';
const sql = renderCraftyDemoCommit(org,slug,branch);
const expected = {products:30,raw:12,customers:8,suppliers:5,recipes:30,lines:66,categories:3};
const empty = Object.fromEntries(Object.keys(expected).map(key => [key,0]));
const check = async (client, scope) => (await client.query(`
  SELECT
  (SELECT count(*)::int FROM public.products WHERE branch_id=$1) AS products,
  (SELECT count(*)::int FROM public.raw_materials WHERE branch_id=$1) AS raw,
  (SELECT count(*)::int FROM public.customers WHERE branch_id=$1) AS customers,
  (SELECT count(*)::int FROM public.suppliers WHERE branch_id=$1) AS suppliers,
  (SELECT count(*)::int FROM public.recipes WHERE branch_id=$1) AS recipes,
  (SELECT count(*)::int FROM public.recipe_items li JOIN public.recipes r ON r.id=li.recipe_id WHERE r.branch_id=$1) AS lines,
  (SELECT count(*)::int FROM public.categories WHERE branch_id=$1 AND name IN ('كراتين شحن','عبوات غذائية مطبوعة','تغليف صناعي')) AS categories
`,[scope])).rows[0];
const scenario = async (statement, error) => {
  await assert.rejects(db.query(statement),error);
  await db.query('ROLLBACK');
};
const snapshot = async () => {
  const tables = ['inventory','inventory_batches','inventory_movements','raw_material_inventory','raw_material_batches','raw_material_movements','sales','purchases','journal_entries','journal_entry_lines','supplier_payments'];
  return (await Promise.all(tables.map(async (rel) => {
    if (!(await standby.query('SELECT to_regclass($1) AS id',['public.' + rel])).rows[0].id) return [rel,null];
    const c = await standby.query('SELECT count(*)::int AS n FROM public.' + rel);
    return [rel,c.rows[0].n];
  })));
};
const authRows = async (user, scope) => {
  await db.query('BEGIN');
  try {
    await db.query("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",
      [user,JSON.stringify({sub:user,role:'authenticated'})]);
    await db.query('SET LOCAL ROLE authenticated');
    const rows = {};
    for (const rel of ['products','raw_materials','customers','suppliers']) {
      const result = await db.query('SELECT name FROM public.' + rel + ' WHERE branch_id=$1 ORDER BY created_at DESC LIMIT 100',[scope]);
      assert.ok(result.rows.every(({name}) => name.includes('تجريبي')), 'visible rows must carry the demo label: ' + rel);
      rows[rel] = result.rowCount;
    }
    if (rows.raw_materials) {
      const units = await db.query(`SELECT distinct m.symbol FROM public.raw_materials r
        JOIN public.measurement_units m ON m.id=r.unit_id
        WHERE r.branch_id=$1 AND m.is_active AND nullif(btrim(m.symbol),'') IS NOT NULL`,[scope]);
      assert.equal(units.rowCount,1,'visible raw materials must resolve to their configured UI unit symbol');
      const resolved = await db.query(`SELECT count(*)::int AS n FROM public.raw_materials r
        JOIN public.measurement_units m ON m.id=r.unit_id
        WHERE r.branch_id=$1 AND m.is_active AND nullif(btrim(m.symbol),'') IS NOT NULL`,[scope]);
      assert.equal(resolved.rows[0].n,rows.raw_materials);
    }
    return rows;
  } finally { await db.query('ROLLBACK'); }
};
await db.connect();
await standby.connect();
try {
  assert.ok((await db.query('SELECT auth.is_ci_stub() AS fixture')).rows[0].fixture);
  assert.ok((await standby.query('SELECT auth.is_ci_stub() AS fixture')).rows[0].fixture);
  assert.match(sql,/COMMIT;\s*$/);
  await db.query('BEGIN');
  await db.query(`INSERT INTO public.organizations(id,name,slug,business_type,business_profile,is_active)
           VALUES ($1,'CRAFTY',$2,'food_manufacturing','{"preset_key":"carton_manufacturing"}',true),
                  ($3,'Other scope',$4,'restaurant','{"preset_key":"restaurant"}',true)`,[org,slug,otherOrg,'crafty-control-'+otherOrg]);
  await db.query(`INSERT INTO public.branches(id,name,name_en,organization_id,is_active)
           VALUES($1,'CRAFTY','CRAFTY',$2,true),($3,'Other branch','Other branch',$4,true)`,[branch,org,other,otherOrg]);
  await db.query("SELECT set_config('app.register_branch','on',true)");
  for (const [id,b] of [[owner,branch],[foreignManager,other]]) {
    const email = id + '@example.invalid';
    await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)',[id,email]);
    await db.query("INSERT INTO public.users(id,email,full_name,role,branch_id,is_active) VALUES($1,$2,'Native CI branch manager','branch_manager',$3,true)",[id,email,b]);
  }
  await db.query('COMMIT');
  await scenario(renderCraftyDemoCommit(org,'wrong-crafty-slug',branch),/CRAFTY_ORGANIZATION_IDENTITY_MISMATCH/);
  await scenario(renderCraftyDemoCommit(org,slug,other),/CRAFTY_BRANCH_IDENTITY_MISMATCH/);
  assert.deepEqual(await check(standby,branch),empty);
  assert.deepEqual(await check(standby,other),empty);
  const before = await snapshot();

  // Fail closed if schema drift makes scope FK enforcement deferrable/absent.
  // This is transactional CI-only DDL, not a live release step.
  const fkResult = await db.query(`SELECT conname FROM pg_constraint
     WHERE conrelid='public.customers'::regclass AND confrelid='public.branches'::regclass
       AND contype='f' AND cardinality(conkey)=1 AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (branch_id)%'`);
  assert.equal(fkResult.rowCount,1);
  const fk = '"' + fkResult.rows[0].conname.replaceAll('"','""') + '"';
  for (const change of ['ALTER CONSTRAINT ' + fk + ' DEFERRABLE INITIALLY DEFERRED', 'DROP CONSTRAINT ' + fk]) {
    await db.query('BEGIN');
    await db.query('ALTER TABLE public.customers ' + change);
    await scenario(sql,/CRAFTY_MISSING_IMMEDIATE_SCOPE_FK: (?:public\.)?customers\.branch_id/);
  }

  // An ordinary writer (not sharing our advisory lock) has looked up the parent
  // branch FK in an open transaction. Refuse import, never wait or mix data.
  await standby.query('BEGIN');
  try {
    await standby.query("INSERT INTO public.customers(id,branch_id,name) VALUES($1,$2,'Uncommitted real customer')",[id(),branch]);
    await scenario(sql,/could not obtain lock on row/);
  } finally { await standby.query('ROLLBACK'); }
  await standby.query('BEGIN');
  try {
    await standby.query("INSERT INTO public.branches(id,name,organization_id,is_active) VALUES($1,'New concurrent branch',$2,true)",[id(),org]);
    await scenario(sql,/could not obtain lock on row/);
  } finally { await standby.query('ROLLBACK'); }

  const result = await db.query(sql);
  assert.ok(result.flatMap(res=>res.rows).some(row=>row.cohort===tag));
  assert.deepEqual(await check(standby,branch),expected);
  assert.deepEqual(await check(standby,other),empty);
  assert.deepEqual(await snapshot(),before);
  const rolesResult=await authRows(owner,branch);
  const foreignResult=await authRows(foreignManager,branch);
  assert.deepEqual(rolesResult,{products:30,raw_materials:12,customers:8,suppliers:5});
  assert.deepEqual(foreignResult,{products:0,raw_materials:0,customers:0,suppliers:0});

  await scenario(sql,/CRAFTY_TARGET_NOT_EMPTY/);
  assert.deepEqual(await check(standby,branch),expected);
  assert.deepEqual(await snapshot(),before);
  const template = readFileSync(new URL('../release-review/crafty-existing-tenant-commit.template.sql',import.meta.url));
  console.log('CRAFTY reviewed operator template SHA-256:',createHash('sha256').update(template).digest('hex'));
  console.log('CRAFTY exact operator SQL SHA-256:',createHash('sha256').update(sql).digest('hex'));
  console.log('CRAFTY native persistence checked:', JSON.stringify({expected,rolesResult,foreignResult,unchanged:before.map(([table])=>table)}));
} finally {
  await db.query('ROLLBACK');
  await standby.query('ROLLBACK');
  await db.end();
  await standby.end();
  // This job owns the disposable service. It is destroyed, never deleted with
  // cascading business records or direct modifications to immutable defaults.
}
