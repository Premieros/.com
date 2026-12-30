import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { renderCraftyDemoPreview } from '../../scripts/db/release-review/render-crafty-demo-preview.mjs';

const dsn = process.env.SUPABASE_DB_URL;
if (!dsn || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(dsn).hostname)) {
  throw new Error('CRAFTY import review test requires disposable loopback PostgreSQL');
}
type PreviewRow = { labeled_cartons: number; raw_materials: number; fictional_customers: number; fictional_suppliers: number };

it('rehearses the exact SQL Editor rollback preview on migrated schema and refuses wrong or nonempty targets', async () => {
  const db = new Client({ connectionString: dsn });
  await db.connect();
  const org = randomUUID(), branch = randomUUID(), otherOrg = randomUUID(), other = randomUUID();
  const slug = 'crafty-local-review-' + org;
  const setupDisposableScope = async (addCustomer = false) => {
    // The exact reviewed SQL starts BEGIN and ends ROLLBACK. On PostgreSQL a
    // second BEGIN on this same session retains the outer transaction, so the
    // reviewed ROLLBACK also removes pre-existing test setup without deleting a
    // branch or hitting business guards for its auto-created dining area.
    await db.query('BEGIN');
    await db.query(`INSERT INTO public.organizations(id,name,slug,business_type,business_profile,is_active)
                    VALUES($1,'CRAFTY',$2,'food_manufacturing','{"preset_key":"carton_manufacturing"}'::jsonb,true),
                          ($3,'Other scope',$4,'restaurant','{"preset_key":"restaurant"}'::jsonb,true)`, [org,slug,otherOrg,'crafty-review-control-'+otherOrg]);
    await db.query(`INSERT INTO public.branches(id,name,name_en,organization_id,is_active)
                    VALUES($1,'CRAFTY','CRAFTY',$2,true),($3,'Other branch','Other branch',$4,true)`, [branch,org,other,otherOrg]);
    if (addCustomer) {
      await db.query('INSERT INTO public.customers(id,branch_id,name) VALUES ($1,$2,$3)', [randomUUID(),branch,'Native CI collision control']);
    }
  };
  const assertNothingPersisted = async () => {
    const remaining = await db.query(`
      SELECT
        (SELECT count(*)::int FROM public.products WHERE branch_id IN ($1,$2)) AS products,
        (SELECT count(*)::int FROM public.raw_materials WHERE branch_id IN ($1,$2)) AS raw,
        (SELECT count(*)::int FROM public.customers WHERE branch_id IN ($1,$2)) AS customers,
        (SELECT count(*)::int FROM public.suppliers WHERE branch_id IN ($1,$2)) AS suppliers,
        (SELECT count(*)::int FROM public.sales WHERE branch_id IN ($1,$2)) AS sales,
        (SELECT count(*)::int FROM public.purchases WHERE branch_id IN ($1,$2)) AS purchases,
        (SELECT count(*)::int FROM public.branches WHERE id IN ($1,$2)) AS branches,
        (SELECT count(*)::int FROM public.organizations WHERE id IN ($3,$4)) AS organizations
    `, [branch,other,org,otherOrg]);
    expect(remaining.rows[0]).toEqual({products:0,raw:0,customers:0,suppliers:0,sales:0,purchases:0,branches:0,organizations:0});
  };
  try {
    expect((await db.query('SELECT auth.is_ci_stub() AS is_fixture')).rows[0]?.is_fixture).toBe(true);
    for (const [sql, error, addCustomer] of [
      [renderCraftyDemoPreview(org,'some-other-slug',branch),'CRAFTY_ORGANIZATION_IDENTITY_MISMATCH',false],
      [renderCraftyDemoPreview(org,slug,other),'CRAFTY_BRANCH_IDENTITY_MISMATCH',false],
      [renderCraftyDemoPreview(org,slug,branch),'CRAFTY_TARGET_NOT_EMPTY',true],
    ] as const) {
      await setupDisposableScope(addCustomer);
      await expect(db.query(sql)).rejects.toThrow(error);
      await db.query('ROLLBACK');
      await assertNothingPersisted();
    }
    const sql = renderCraftyDemoPreview(org,slug,branch);
    expect(sql).toMatch(/ROLLBACK;\s*$/);
    await setupDisposableScope();
    const result = await db.query<PreviewRow>(sql);
    const statements = Array.isArray(result) ? result : [result];
    expect(statements.flatMap(item => item.rows)).toContainEqual({
      labeled_cartons:30,raw_materials:12,fictional_customers:8,fictional_suppliers:5,
    });
    await assertNothingPersisted();
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
