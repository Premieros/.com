// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const migration = (name: string) => readFileSync(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');

it('allows writes only to the actor’s own active, registered website; public reads stay available', async () => {
  const db = new PGlite();
  const bunker = '20000000-0000-4000-8000-000000000001';
  const noSite = '20000000-0000-4000-8000-000000000002';
  const otherSite = '20000000-0000-4000-8000-000000000003';
  const actorId = '30000000-0000-4000-8000-000000000001';
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema qr_private; create schema auth;
      grant usage on schema qr_private, auth to anon, authenticated, service_role;
      create function auth.uid() returns uuid language sql as $$
        select nullif(current_setting('test.actor', true), '')::uuid
      $$;
      create function public.can_permission(p text) returns boolean language sql as $$
        select p = current_setting('test.permission', true)
      $$;
      create function public.user_may_access_branch(p uuid) returns boolean language sql as $$
        select p::text = any(string_to_array(current_setting('test.branches', true), ','))
      $$;
      create table public.users(id uuid primary key, is_active boolean not null);
      create table public.roles(role text, permissions jsonb);
      create table public.organizations(id uuid primary key, is_active boolean, slug text);
      create table public.branches(id uuid primary key, organization_id uuid, is_active boolean);
      insert into public.organizations values ('${bunker}', true, 'bunker'), ('${otherSite}', true, 'other');
      insert into public.branches values ('${bunker}','${bunker}',true), ('${noSite}','${bunker}',true), ('${otherSite}','${otherSite}',true);
      insert into public.users values ('${actorId}',true);
    `);
    const staff = migration('20261114001719_premier_qr_table_ordering').split('CREATE OR REPLACE FUNCTION qr_private.menu(')[0];
    await db.exec(staff.slice(staff.indexOf('CREATE OR REPLACE FUNCTION qr_private.require_staff(')));
    const settings = migration('20261114013903_customer_experience_qr_table_ordering').split('-- Availability')[0];
    await db.exec(settings.slice(settings.indexOf('CREATE OR REPLACE FUNCTION qr_private.require_settings(')));

    for (const name of [
      '20261121090000_bunker_branch_website_settings_handoff',
      '20261121130032_branch_website_central_content',
      '20261121131705_branch_website_content_private_execution',
      '20261121160253_website_inline_edit_permission',
      '20261122090000_bunker_photo_atomic_save',
    ]) await db.exec(migration(name));
    const contact = migration('20261122120000_branch_customer_support');
    await db.exec(contact.slice(contact.indexOf('-- Reuse the existing social settings')).replace(/\n/g, '\r\n'));
    await db.exec(migration('20261130073453_restore_guarded_website_content_rpc_execution'));
    const publicationMigration = migration('20261213090000_branch_website_publication_scope');
    // An unrelated tenant with content is not a candidate for the Bunker origin.
    await db.query('insert into public.branch_website_content(branch_id) values ($1)', [otherSite]);
    await db.exec('begin');
    await db.exec(publicationMigration);
    expect((await db.query('select branch_id from qr_private.branch_site_publications')).rows).toEqual([]);
    await db.exec('rollback');

    // Two active branches with existing content in the same tenant are ambiguous.
    await db.exec('begin');
    await db.query('insert into public.branch_website_content(branch_id) values ($1),($2)', [bunker, noSite]);
    await db.exec(publicationMigration);
    expect((await db.query('select branch_id from qr_private.branch_site_publications')).rows).toEqual([]);
    await db.exec('rollback');

    // A single content-bearing Bunker branch must be selected by its relationship,
    // with a synthetic ID unrelated to production and an active site-less decoy.
    await db.query('insert into public.branch_website_content(branch_id) values ($1)', [bunker]);
    await db.exec(publicationMigration);
    expect((await db.query('select branch_id, origin from qr_private.branch_site_publications')).rows)
      .toEqual([{ branch_id: bunker, origin: 'https://bunker-egy.com' }]);
    await db.query('insert into qr_private.branch_site_publications(branch_id, origin) values ($1,$2)', [otherSite, 'https://other.example']);
    await db.exec('set role authenticated');
    await db.query("select set_config('test.actor',$1,false), set_config('test.branches',$2,false), set_config('test.permission','website.edit',false)", [actorId, `${bunker},${noSite}`]);
    const origin = async (branch: string) =>
      (await db.query<{ origin: string | null }>('select public.branch_website_editor_origin($1) origin', [branch])).rows[0].origin;
    const writers = [
      "public.branch_website_content_save($1, '{\"heroCopy\":\"fixture\"}'::jsonb, 0)",
      "public.branch_website_links_save($1, '{\"website\":\"https://fixture.example\"}'::jsonb)",
      "public.branch_website_photos_save($1, '{}'::jsonb)",
      "public.branch_website_photo_save_one($1, 'heroImage', 'https://fixture.example/photo.jpg', '')",
      "public.branch_website_theme_save($1, 'light')",
    ];
    const upload = async (branch: string) =>
      (await db.query<{ allowed: boolean }>('select public.branch_website_photo_upload_allowed($1) allowed', [`${branch}/heroImage/40000000-0000-4000-8000-000000000001.jpg`])).rows[0].allowed;

    expect(await origin(bunker)).toBe('https://bunker-egy.com');
    expect(await origin(noSite)).toBeNull();
    expect(await origin(otherSite)).toBeNull();
    for (const writer of writers) {
      await expect(db.query('select '+writer, [noSite])).rejects.toThrow('WEBSITE_PUBLICATION_REQUIRED');
      await expect(db.query('select '+writer, [otherSite])).rejects.toThrow('QR_PERMISSION_DENIED');
      await db.query('select '+writer, [bunker]);
    }
    expect(await upload(bunker)).toBe(true);
    expect(await upload(noSite)).toBe(false);
    expect(await upload(otherSite)).toBe(false);
    await expect(db.query('update qr_private.branch_site_publications set enabled = true')).rejects.toThrow('permission denied');

    await db.query("select set_config('test.branches',$1,false)", [otherSite]);
    expect(await origin(otherSite)).toBe('https://other.example');
    expect(await origin(bunker)).toBeNull();
    await db.query('select public.branch_website_theme_save($1,$2)', [otherSite, 'light']);
    await db.query("select set_config('test.branches',$1,false), set_config('test.permission','settings.manage',false)", [bunker]);
    expect(await origin(bunker)).toBeNull();
    await expect(db.query('select public.branch_website_theme_save($1,$2)',[bunker,'dark'])).rejects.toThrow('QR_PERMISSION_DENIED');

    await db.exec('reset role; set role anon');
    await expect(origin(bunker)).rejects.toThrow('permission denied');
    const publicRead = await db.query<{ theme: string }>("select public.branch_website_theme_public('bunker') theme");
    expect(publicRead.rows[0].theme).toBe('light');
    await db.exec('reset role');
    await db.query('update qr_private.branch_site_publications set enabled=false where branch_id=$1', [bunker]);
    await db.exec("set role authenticated; select set_config('test.permission','website.edit',false);");
    expect(await origin(bunker)).toBeNull();
    expect(await upload(bunker)).toBe(false);
  } finally {
    await db.close();
  }
}, 20000);
