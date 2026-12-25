-- Disables settings mutations, retaining historical route availability.
revoke execute on function public.set_organization_branch_addon(uuid,uuid,text,boolean)
 from public,anon,authenticated,service_role;
