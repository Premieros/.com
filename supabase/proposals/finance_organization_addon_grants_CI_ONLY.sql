-- Disposable CI proposal only. No admission or activation.
grant execute on function public.get_organization_addon_catalog(uuid),
 public.set_organization_branch_addon(uuid,uuid,text,boolean),
 public.get_branch_addon_availability(uuid[]) to authenticated;
