-- Optional feature settings, independent from legacy default-on modules.
-- Admission is operator-controlled; the UI cannot add an unapproved branch.
-- A pause stops new receipts but keeps all historical accounting recoverable.
create function public.get_organization_addon_catalog(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or public.is_super_admin() is not true or p_organization_id is null
    or not exists(select 1 from public.organizations o where o.id=p_organization_id)
    then raise exception 'NOT_ALLOWED'; end if;
  return jsonb_build_object('organization_id',p_organization_id,'rows',coalesce((
    select jsonb_agg(jsonb_build_object('feature_key','incoming_cheques','name_ar','الشيكات الواردة',
      'name_en','Incoming cheques','branch_id',b.id,'branch_name',b.name,'admitted',p.branch_id is not null,
      'enabled',coalesce(p.enabled,false) and b.is_active,'active',b.is_active) order by b.name,b.id)
    from public.branches b left join private.finance_incoming_cheque_pilots p on p.branch_id=b.id
    where b.organization_id=p_organization_id),'[]'::jsonb));
end $$;
revoke all on function public.get_organization_addon_catalog(uuid) from public,anon,authenticated,service_role;

create function public.set_organization_branch_addon(p_organization_id uuid,p_branch_id uuid,p_feature_key text,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare previous boolean;
begin
  if auth.uid() is null or public.is_super_admin() is not true or p_enabled is null
    or p_feature_key is distinct from 'incoming_cheques'
    or not exists(select 1 from public.branches b where b.id=p_branch_id and b.organization_id=p_organization_id and b.is_active)
    then raise exception 'NOT_ALLOWED'; end if;
  select enabled into previous from private.finance_incoming_cheque_pilots where branch_id=p_branch_id for update;
  if not found then raise exception 'ADDON_BRANCH_NOT_ADMITTED'; end if;
  if previous is distinct from p_enabled then
    update private.finance_incoming_cheque_pilots set enabled=p_enabled,enabled_at=now() where branch_id=p_branch_id;
    perform public.log_audit_action(p_branch_id,
      case when p_enabled then 'enable_organization_branch_addon' else 'disable_organization_branch_addon' end,
      'organization_branch_addon',p_branch_id,
      jsonb_build_object('organization_id',p_organization_id,'feature_key',p_feature_key,'enabled',p_enabled));
  end if;
  return jsonb_build_object('organization_id',p_organization_id,'branch_id',p_branch_id,'feature_key',p_feature_key,'enabled',p_enabled);
end $$;
revoke all on function public.set_organization_branch_addon(uuid,uuid,text,boolean) from public,anon,authenticated,service_role;

-- A caller sees only explicitly requested branches it may access, and never
-- learns another tenant's configuration. "admitted" remains true after pause,
-- which keeps historical readers mounted instead of reverting to native paid.
create function public.get_branch_addon_availability(p_branch_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or p_branch_ids is null or cardinality(p_branch_ids) not between 1 and 100
    or array_position(p_branch_ids,null) is not null
    or cardinality(p_branch_ids)<>(select count(distinct v) from unnest(p_branch_ids) v)
    or exists(select 1 from unnest(p_branch_ids) v where public.user_may_access_branch(v) is not true
      or not exists(select 1 from public.branches b where b.id=v))
    then raise exception 'NOT_ALLOWED'; end if;
  return jsonb_build_object('rows',(
    select jsonb_agg(jsonb_build_object('branch_id',b.id,'feature_key','incoming_cheques',
      'admitted',p.branch_id is not null,'enabled',coalesce(p.enabled,false) and b.is_active) order by b.id)
    from public.branches b left join private.finance_incoming_cheque_pilots p on p.branch_id=b.id
    where b.id=any(p_branch_ids)));
end $$;
revoke all on function public.get_branch_addon_availability(uuid[]) from public,anon,authenticated,service_role;
