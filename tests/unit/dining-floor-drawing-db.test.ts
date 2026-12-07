// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const branch = '00000000-0000-4000-8000-000000000001';
const area = '00000000-0000-4000-8000-000000000002';
const otherArea = '00000000-0000-4000-8000-000000000003';
const wall = { kind: 'wall', x1: 20, y1: 30, x2: 180, y2: 30 };

it('saves drawings only for authorized areas and rejects stale revisions', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT
        CASE WHEN current_user = 'anon' THEN NULL ELSE '${branch}'::uuid END $$;
      CREATE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$
        SELECT current_setting('plan.allow_edit', true) = 'yes' AND $1='floor_plan.manage' $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1='${branch}'::uuid $$;
      CREATE TABLE public.dining_areas(id uuid PRIMARY KEY, branch_id uuid NOT NULL, updated_at timestamptz, is_default boolean);
      INSERT INTO public.dining_areas VALUES ('${area}', '${branch}', now(), true),
        ('${otherArea}', '${otherArea}', now(), false);
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261207153000_dining_area_floor_drawing.sql', import.meta.url), 'utf8'));
    const save = async (id: string, revision: number, elements: unknown) => (await db.query<{ result: unknown }>(
      'SELECT public.floor_plan_save_drawing($1, $2, $3::jsonb) AS result', [id, revision, JSON.stringify(elements)],
    )).rows[0].result;

    await db.exec("SET ROLE anon");
    await expect(save(area, 0, [wall])).rejects.toThrow('permission denied');
    await db.exec("SET ROLE authenticated; SELECT set_config('plan.allow_edit', 'no', false)");
    expect(await save(area, 0, [wall])).toEqual({ success: false, error: 'PERMISSION_DENIED' });
    await db.exec("SELECT set_config('plan.allow_edit', 'yes', false)");
    expect(await save(otherArea, 0, [wall])).toEqual({ success: false, error: 'PERMISSION_DENIED' });
    expect(await save(area, 0, [{ ...wall, x1: -10 }])).toEqual({ success: false, error: 'INVALID_FLOOR_DRAWING' });
    expect(await save(area, 0, [{ ...wall, kind: 'label', text: ' ' }])).toEqual({ success: false, error: 'INVALID_FLOOR_DRAWING' });
    expect(await save(area, 0, [wall])).toEqual({ success: true, revision: 1 });
    expect(await save(area, 0, [wall])).toEqual({ success: true, revision: 1 });
    expect(await save(area, 0, [])).toEqual({ success: false, error: 'FLOOR_DRAWING_CHANGED' });

    await db.exec('RESET ROLE');
    const { rows } = await db.query('SELECT floor_drawing, floor_drawing_revision FROM public.dining_areas WHERE id=$1', [area]);
    expect(rows).toEqual([{ floor_drawing: [wall], floor_drawing_revision: 1 }]);
  } finally {
    await db.close();
  }
}, 20_000);
