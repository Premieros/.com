// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const branch = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const area = '00000000-0000-4000-8000-000000000003';
const otherArea = '00000000-0000-4000-8000-000000000004';
const customTable = '00000000-0000-4000-8000-000000000005';
const occupiedTable = '00000000-0000-4000-8000-000000000006';
const mainArea = '00000000-0000-4000-8000-000000000007';

it('keeps table and order history and isolates hall background reads and writes', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE ROLE anon;
      CREATE SCHEMA auth;
      CREATE SCHEMA qr_private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${branch}'::uuid $$;
      CREATE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$
        SELECT current_setting('floor.qa_manage', true) = 'yes' AND $1 = 'floor_plan.manage' $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1::text = current_setting('floor.qa_branch', true) $$;
      CREATE TABLE public.dining_areas(id uuid PRIMARY KEY, branch_id uuid NOT NULL, is_default boolean, updated_at timestamptz);
      CREATE TABLE public.dining_tables(id uuid PRIMARY KEY, branch_id uuid NOT NULL,
        area_id uuid REFERENCES public.dining_areas(id) ON DELETE SET NULL, status text, is_active boolean, updated_at timestamptz);
      CREATE TABLE public.orders(id uuid PRIMARY KEY, table_id uuid REFERENCES public.dining_tables(id), status text);
      CREATE TABLE qr_private.requests(branch_id uuid, table_id uuid, requested_table_id uuid, assigned_table_id uuid, status text);
      GRANT SELECT ON public.dining_areas TO authenticated;
      INSERT INTO public.dining_areas VALUES ('${area}', '${branch}', false, now()), ('${otherArea}', '${other}', false, now()), ('${mainArea}', '${branch}', true, now());
      INSERT INTO public.dining_tables VALUES ('${customTable}', '${branch}', '${area}', 'vacant', true, now()),
        ('${occupiedTable}', '${branch}', '${area}', 'occupied', true, now());
      INSERT INTO public.orders VALUES ('${customTable}', '${customTable}', 'completed'),
        ('${occupiedTable}', '${occupiedTable}', 'open');
      INSERT INTO qr_private.requests VALUES ('${branch}', '${occupiedTable}', '${customTable}', NULL, 'pending');
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261207160000_floor_plan_photos_and_safe_removal.sql', import.meta.url), 'utf8'));
    const call = async (sql: string, args: unknown[]) =>
      (await db.query<{ result: Record<string, unknown> }>(`SELECT ${sql} AS result`, args)).rows[0].result;
    const photo = (id: string, revision: string | null = null) =>
      call('public.floor_plan_set_background($1, $2, $3, 900, 600)', [id, revision, 'data:image/jpeg;base64,/9j/Zg==']);
    const archive = (id: string) => call('public.floor_plan_archive_table($1)', [id]);
    const remove = (id: string, keep: boolean) => call('public.floor_plan_remove_custom_area($1, $2)', [id, keep]);

    await db.exec(`SET ROLE authenticated; SELECT set_config('floor.qa_branch', '${branch}', false), set_config('floor.qa_manage', 'no', false)`);
    expect(await photo(area)).toMatchObject({ error: 'PERMISSION_DENIED' });
    expect(await archive(customTable)).toMatchObject({ error: 'PERMISSION_DENIED' });
    await db.exec("SELECT set_config('floor.qa_manage', 'yes', false)");
    expect(await photo(otherArea)).toMatchObject({ error: 'PERMISSION_DENIED' });
    expect(await remove(mainArea, true)).toMatchObject({ error: 'DEFAULT_AREA_FIXED' });
    const saved = await photo(area);
    expect(saved).toMatchObject({ success: true, background: { width: 900, height: 600 } });
    expect(await photo(area)).toMatchObject({ error: 'FLOOR_BACKGROUND_CHANGED' });
    expect((await db.query('SELECT image_data FROM public.dining_area_backgrounds')).rows).toHaveLength(1);
    await db.exec(`SELECT set_config('floor.qa_branch', '${other}', false)`);
    expect((await db.query('SELECT image_data FROM public.dining_area_backgrounds')).rows).toHaveLength(0);
    await db.exec(`SELECT set_config('floor.qa_branch', '${branch}', false)`);
    expect(await archive(occupiedTable)).toMatchObject({ error: 'FLOOR_TABLE_IN_USE' });
    expect(await archive(customTable)).toMatchObject({ error: 'FLOOR_TABLE_IN_USE' });

    await db.exec("RESET ROLE; UPDATE qr_private.requests SET status='rejected'; SET ROLE authenticated");
    expect(await archive(customTable)).toMatchObject({ success: true });
    expect(await archive(customTable)).toMatchObject({ success: true });
    expect(await remove(area, false)).toMatchObject({ error: 'AREA_HAS_TABLES', tables: 1 });
    expect(await remove(area, true)).toMatchObject({ success: true, tables: 1 });
    await db.exec('RESET ROLE');
    expect((await db.query('SELECT area_id, is_active FROM public.dining_tables ORDER BY id')).rows).toEqual([
      { area_id: null, is_active: false }, { area_id: null, is_active: true },
    ]);
    expect((await db.query('SELECT table_id FROM public.orders ORDER BY id')).rows).toEqual([
      { table_id: customTable }, { table_id: occupiedTable },
    ]);
    expect((await db.query('SELECT * FROM public.dining_area_backgrounds')).rows).toHaveLength(0);
  } finally {
    await db.close();
  }
}, 20_000);
