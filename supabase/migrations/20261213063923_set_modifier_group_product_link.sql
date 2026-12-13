-- Edit only one product's membership in a preexisting reusable modifier group.
-- Never replace all memberships or change the group's options/definitions.
create function public.set_modifier_group_product_link(
  p_product_id uuid, p_branch_id uuid, p_group_id uuid, p_linked boolean
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_sort integer;
  v_was_linked boolean;
begin
  if v_uid is null then
    return jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  end if;
  if not exists (select 1 from public.users u where u.id = v_uid and u.is_active)
     or not coalesce(public.can_permission('products.modifiers.manage'), false) then
    return jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED');
  end if;
  if p_branch_id is null
     or not coalesce(public.user_may_access_branch(p_branch_id), false)
     or not exists (select 1 from public.branches b where b.id = p_branch_id and b.is_active) then
    return jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  end if;
  if p_product_id is null or p_group_id is null or p_linked is null then
    return jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_LINK');
  end if;

  -- Share the existing group row lock used by the central group editor.
  select g.sort_order into v_sort
  from public.product_modifier_groups g
  where g.id = p_group_id and g.branch_id = p_branch_id and g.is_active
  for no key update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_NOT_FOUND');
  end if;

  perform 1 from public.products p
  where p.id = p_product_id and p.branch_id = p_branch_id and p.is_active
  for no key update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_IN_BRANCH');
  end if;

  select exists (
    select 1 from public.product_modifier_group_products gp
     where gp.group_id = p_group_id and gp.product_id = p_product_id and gp.branch_id = p_branch_id
  ) into v_was_linked;
  if v_was_linked = p_linked then
    return jsonb_build_object('success', true, 'linked', p_linked);
  end if;

  -- Match the existing in-flight-order protection: do not change the
  -- required selections or the interpretation of already selected options.
  if exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.product_id = p_product_id and o.branch_id = p_branch_id
      and o.status in ('open', 'held')
  ) then
    return jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_HAS_OPEN_ORDERS');
  end if;

  if p_linked then
    insert into public.product_modifier_group_products(group_id, product_id, branch_id, sort_order)
    values (p_group_id, p_product_id, p_branch_id, v_sort)
    on conflict (group_id, product_id) do nothing;
  else
    delete from public.product_modifier_group_products gp
    where gp.group_id = p_group_id and gp.product_id = p_product_id and gp.branch_id = p_branch_id;
  end if;
  return jsonb_build_object('success', true, 'linked', p_linked);
end
$function$;

revoke all on function public.set_modifier_group_product_link(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_modifier_group_product_link(uuid, uuid, uuid, boolean)
  to authenticated;
