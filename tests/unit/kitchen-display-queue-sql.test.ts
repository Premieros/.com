// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('joins only authorized queue rows to same-branch card metadata', async () => {
  const db = new PGlite();
  const branch = '00000000-0000-0000-0000-000000000001';
  const other = '00000000-0000-0000-0000-000000000002';
  const order = '00000000-0000-0000-0000-000000000003';
  const hidden = '00000000-0000-0000-0000-000000000004';
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT '00000000-0000-0000-0000-000000000005'::uuid $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS
        $$ SELECT $1 = '${branch}'::uuid $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS
        $$ SELECT current_setting('test.kds', true) = 'allow' $$;
      CREATE TABLE public.orders(id uuid PRIMARY KEY, branch_id uuid, table_id uuid, cashier_id uuid, order_type text);
      CREATE TABLE public.dining_tables(id uuid PRIMARY KEY, branch_id uuid, name text);
      CREATE TABLE public.users(id uuid PRIMARY KEY, full_name text, email text);
      INSERT INTO public.users VALUES (auth.uid(), ' Operator ', null);
      INSERT INTO public.dining_tables VALUES ('00000000-0000-0000-0000-000000000006', '${other}', 'Private Table');
      INSERT INTO public.orders VALUES
        ('${order}', '${branch}', '00000000-0000-0000-0000-000000000006', auth.uid(), 'takeaway'),
        ('${hidden}', '${other}', null, auth.uid(), 'delivery');
      CREATE FUNCTION public.get_kitchen_queue(text, uuid)
      RETURNS TABLE(order_id uuid, station text, created_at timestamptz, order_number text, items jsonb)
      LANGUAGE sql AS $$
        SELECT id, 'kitchen', now(), '51', '[{"send_parts":[{"quantity":1}]}]'::jsonb
        FROM public.orders WHERE $1 = 'kitchen'
      $$;
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261209103000_kitchen_display_queue_context.sql', import.meta.url), 'utf8'));
    const read = async (station: string, scope: string) => (await db.query<{ cards: unknown[] }>(
      'SELECT public.get_kitchen_display_queue($1, $2) AS cards', [station, scope],
    )).rows[0].cards;

    await db.exec("SET ROLE anon");
    await expect(read('kitchen', branch)).rejects.toThrow(/permission denied/);
    await db.exec("SET ROLE authenticated");
    expect(await read('kitchen', branch)).toEqual([]);
    await db.exec("SET test.kds = 'allow'");
    expect(await read('bar', branch)).toEqual([]);
    expect(await read('kitchen', other)).toEqual([]);
    expect(await read('kitchen', branch)).toEqual([expect.objectContaining({
      order_id: order,
      items: [{ send_parts: [{ quantity: 1 }] }],
      display_context: { table_name: null, operator_name: 'Operator', order_type: 'takeaway' },
    })]);
  } finally {
    await db.close();
  }
}, 15_000);
