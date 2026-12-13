// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const ids = {
  branch: '10000000-0000-4000-8000-000000000001',
  otherBranch: '10000000-0000-4000-8000-000000000002',
  user: '10000000-0000-4000-8000-000000000003',
  group: '10000000-0000-4000-8000-000000000004',
  otherGroup: '10000000-0000-4000-8000-000000000005',
  target: '10000000-0000-4000-8000-000000000006',
  neighbor: '10000000-0000-4000-8000-000000000007',
  outside: '10000000-0000-4000-8000-000000000008',
  openOrder: '10000000-0000-4000-8000-000000000009',
};

it('changes only one same-branch join, rejects unauthorized and open-order changes, and is idempotent', async () => {
  const db = new PGlite();
  try {
    const z = ids;
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('fixture.user', true), '')::uuid $$;
      create function public.can_permission(text) returns boolean language sql as $$ select current_setting('fixture.permit', true) = $1 $$;
      create function public.user_may_access_branch(uuid) returns boolean language sql as $$ select current_setting('fixture.branch', true) = $1::text $$;
      create table public.users(id uuid primary key, is_active boolean);
      create table public.branches(id uuid primary key, is_active boolean);
      create table public.products(id uuid primary key, branch_id uuid, is_active boolean);
      create table public.product_modifier_groups(id uuid primary key, branch_id uuid, sort_order integer, is_active boolean, name text);
      create table public.product_modifier_options(id integer primary key, group_id uuid, label text);
      create table public.product_modifier_group_products(
        group_id uuid, product_id uuid, branch_id uuid, sort_order integer, primary key(group_id, product_id)
      );
      create table public.orders(id uuid primary key, branch_id uuid, status text);
      create table public.order_items(product_id uuid, order_id uuid);
      insert into public.branches values ('${z.branch}', true), ('${z.otherBranch}', true);
      insert into public.users values ('${z.user}', true);
      insert into public.products values ('${z.target}', '${z.branch}', true), ('${z.neighbor}', '${z.branch}', true), ('${z.outside}', '${z.otherBranch}', true);
      insert into public.product_modifier_groups values
        ('${z.group}', '${z.branch}', 7, true, 'Original'), ('${z.otherGroup}', '${z.otherBranch}', 4, true, 'Other');
      insert into public.product_modifier_options values (1, '${z.group}', 'Original option');
      insert into public.product_modifier_group_products values ('${z.group}', '${z.neighbor}', '${z.branch}', 3);
      insert into public.orders values ('${z.openOrder}', '${z.branch}', 'held');
      insert into public.order_items values ('${z.neighbor}', '${z.openOrder}');
    `);
    const sql = readFileSync(new URL('../../supabase/migrations/20261213063923_set_modifier_group_product_link.sql', import.meta.url), 'utf8');
    await db.exec(sql);
    const change = async (linked: boolean, product = z.target, branch = z.branch, group = z.group) => {
      const res = await db.query<{ result: { success: boolean; error?: string; linked?: boolean } }>(
        'select public.set_modifier_group_product_link($1,$2,$3,$4) result', [product, branch, group, linked]);
      return res.rows[0].result;
    };
    await db.exec('set role anon');
    await expect(change(true)).rejects.toThrow('permission denied');
    await db.exec('reset role; set role authenticated');
    await db.query("select set_config('fixture.user',$1,false),set_config('fixture.branch',$2,false)", [z.user, z.branch]);
    expect(await change(true)).toMatchObject({ success: false, error: 'PERMISSION_DENIED' });
    await db.query("select set_config('fixture.permit','products.modifiers.manage',false)");
    expect(await change(true, z.outside, z.otherBranch, z.otherGroup)).toMatchObject({ success: false, error: 'BRANCH_MISMATCH' });
    expect(await change(true, z.outside)).toMatchObject({ success: false, error: 'PRODUCT_NOT_IN_BRANCH' });
    expect(await change(true, z.target, z.branch, z.otherGroup)).toMatchObject({ success: false, error: 'MODIFIER_GROUP_NOT_FOUND' });
    expect(await change(false, z.neighbor)).toMatchObject({ success: false, error: 'MODIFIER_GROUP_HAS_OPEN_ORDERS' });
    expect(await change(true)).toEqual({ success: true, linked: true });
    expect(await change(true)).toEqual({ success: true, linked: true });
    expect(await change(false)).toEqual({ success: true, linked: false });
    expect(await change(false)).toEqual({ success: true, linked: false });

    await db.exec('reset role');
    expect((await db.query('select product_id, sort_order from public.product_modifier_group_products')).rows)
      .toEqual([{ product_id: z.neighbor, sort_order: 3 }]);
    expect((await db.query('select name, sort_order from public.product_modifier_groups where id=$1', [z.group])).rows)
      .toEqual([{ name: 'Original', sort_order: 7 }]);
    expect((await db.query('select label from public.product_modifier_options')).rows)
      .toEqual([{ label: 'Original option' }]);
    await db.query('update public.branches set is_active=false where id=$1', [z.branch]);
    await db.exec('set role authenticated');
    expect(await change(true)).toMatchObject({ success: false, error: 'BRANCH_MISMATCH' });
  } finally {
    await db.close();
  }
}, 20000);
