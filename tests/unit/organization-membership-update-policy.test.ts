import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  'supabase/migrations/20261213114800_require_admin_for_membership_updates.sql',
  'utf8',
);

describe('Premier organization membership maintenance', () => {
  it('limits both ends of membership updates to the current admin predicate and preserves the read policy', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE authenticated NOLOGIN;
        CREATE TABLE public.organization_members(id integer PRIMARY KEY, is_active boolean NOT NULL);
        ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
        CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
        CREATE POLICY organization_members_select ON public.organization_members FOR SELECT TO authenticated USING (true);
        CREATE POLICY organization_members_update ON public.organization_members FOR UPDATE TO authenticated
          USING (current_user <> '') WITH CHECK (true);
      `);
      const readPolicies = () => db.query<{ policyname: string; cmd: string; qual: string; with_check: string }>(
        "SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'organization_members' ORDER BY policyname",
      );
      const before = await readPolicies();
      await db.exec(migration);
      await db.exec(migration);
      const after = await readPolicies();
      expect(after.rows).toHaveLength(2);
      expect(after.rows[0]).toEqual(before.rows[0]);
      expect(after.rows[1]).toMatchObject({ policyname: 'organization_members_update', cmd: 'UPDATE' });
      expect(after.rows[1].qual).toMatch(/SELECT (public\.)?is_pos_admin\(\)/i);
      expect(after.rows[1].with_check).toMatch(/SELECT (public\.)?is_pos_admin\(\)/i);
    } finally {
      await db.close();
    }
  });
});
