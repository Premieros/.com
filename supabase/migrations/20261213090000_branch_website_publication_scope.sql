-- Only an active branch with an explicitly registered, active website may edit it.
-- Site registration is maintained by trusted migrations/operators, not settings UIs.
create table qr_private.branch_site_publications (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  origin text not null unique
    check (origin ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$'),
  enabled boolean not null default true
);
alter table qr_private.branch_site_publications enable row level security;
revoke all on qr_private.branch_site_publications from public, anon, authenticated, service_role;

-- Bootstrap this one existing publication using its tenant's stable public slug
-- and existing website content. If no branch or multiple branches qualify,
-- leave it unregistered rather than picking an arbitrary branch.
with candidates as (
  select b.id, count(*) over () as candidate_count
  from public.organizations o
  join public.branches b on b.organization_id = o.id and b.is_active
  join public.branch_website_content c on c.branch_id = b.id
  where o.slug = 'bunker' and o.is_active
)
insert into qr_private.branch_site_publications(branch_id, origin)
select id, 'https://bunker-egy.com'
from candidates where candidate_count = 1;

create function qr_private.branch_website_editor_origin(p_branch uuid) returns text
language plpgsql stable security definer set search_path = '' as $f$
begin
  if auth.uid() is null
     or not coalesce(public.user_may_access_branch(p_branch), false)
     or not coalesce(public.can_permission('website.edit'), false)
     or not exists (select 1 from public.users where id = auth.uid() and is_active)
  then return null; end if;
  return (
    select pub.origin
    from qr_private.branch_site_publications pub
    join public.branches b on b.id = pub.branch_id and b.is_active
    join public.organizations o on o.id = b.organization_id and o.is_active
    where pub.branch_id = p_branch and pub.enabled
  );
end
$f$;
revoke all on function qr_private.branch_website_editor_origin(uuid) from public, anon, service_role;
grant execute on function qr_private.branch_website_editor_origin(uuid) to authenticated;

create function public.branch_website_editor_origin(p_branch uuid) returns text
language sql stable security invoker set search_path = '' as $f$
  select qr_private.branch_website_editor_origin(p_branch)
$f$;
revoke all on function public.branch_website_editor_origin(uuid) from public, anon, service_role;
grant execute on function public.branch_website_editor_origin(uuid) to authenticated;

-- Existing text/photo RPCs (including single-photo writes and Storage uploads)
-- already call this common guard. Preserve the normal branch/actor check.
create or replace function qr_private.require_website(p_branch uuid) returns void
language plpgsql security invoker set search_path = '' as $f$
begin
  perform qr_private.require_staff(p_branch, 'website.edit');
  if qr_private.branch_website_editor_origin(p_branch) is null then
    raise exception 'WEBSITE_PUBLICATION_REQUIRED' using errcode = '42501';
  end if;
end
$f$;

-- Social links previously permitted general settings managers as a fallback;
-- theme writes had that fallback too. Keep validation and write logic intact,
-- but use the same publication and branch authorization at every editor entry.
do $website_guard$
declare
  target regprocedure;
  definition text;
  prior text;
begin
  foreach target in array array[
    'public.branch_website_links_settings(uuid)'::regprocedure,
    'public.branch_website_links_save(uuid,jsonb)'::regprocedure,
    'public.branch_website_theme_settings(uuid)'::regprocedure,
    'public.branch_website_theme_save(uuid,text)'::regprocedure
  ] loop
    -- Older migrations may have been applied from Windows checkouts.
    definition := replace(pg_get_functiondef(target), chr(13) || chr(10), chr(10));
    prior := case when target::text like '%branch_website_links_%' then
      'if public.can_permission(''website.edit'') then perform qr_private.require_website(p_branch);
       else perform qr_private.require_settings(p_branch); end if;'
      else 'perform qr_private.require_settings(p_branch);' end;
    if strpos(definition, prior) = 0 then
      raise exception 'Unexpected website authorization guard in %', target;
    end if;
    definition := replace(definition, prior, 'perform qr_private.require_website(p_branch);');
    -- The original save validator used a key alias colliding with its PL/pgSQL
    -- loop variable. Qualify the alias so valid authorized writes still work.
    if target::text like '%branch_website_links_save%' then
      definition := replace(definition,
        'from jsonb_object_keys(p_links) k where k not in',
        'from jsonb_object_keys(p_links) as link_keys(key_name) where link_keys.key_name not in');
    end if;
    execute definition;
  end loop;
end
$website_guard$;
