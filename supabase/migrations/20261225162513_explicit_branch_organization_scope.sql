-- Derive organization association from actual branch assignments, not membership
-- rows or an owner's implicit access to all sibling branches. No existing users,
-- roles, grants, organizations, memberships or business rows are rewritten.
BEGIN;

CREATE FUNCTION private.assigned_user_branches(p_user_id uuid)
RETURNS TABLE(branch_id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT home.id,home.organization_id
  FROM public.users u JOIN public.branches home ON home.id=u.branch_id
  WHERE u.id=p_user_id AND u.is_active
  UNION
  SELECT granted.id,granted.organization_id
  FROM public.users u
  JOIN public.user_branch_access a ON a.user_id=u.id
  JOIN public.branches granted ON granted.id=a.branch_id
  LEFT JOIN public.branches home ON home.id=u.branch_id
  WHERE u.id=p_user_id AND u.is_active
    AND (u.role<>'owner' OR granted.organization_id=home.organization_id);
$function$;
REVOKE ALL ON FUNCTION private.assigned_user_branches(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.user_may_access_branch(p_branch_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_pos_admin()
    OR EXISTS (SELECT 1 FROM private.assigned_user_branches(auth.uid()) a WHERE a.branch_id=p_branch_id)
  );
$function$;

CREATE OR REPLACE FUNCTION public.user_organization_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT o.id FROM public.organizations o
  WHERE public.is_pos_admin()
     OR EXISTS (SELECT 1 FROM private.assigned_user_branches(auth.uid()) a WHERE a.organization_id=o.id);
$function$;

CREATE OR REPLACE FUNCTION public.user_branch_ids_for_organization(p_organization_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT b.id FROM public.branches b
  WHERE b.organization_id=p_organization_id AND public.user_may_access_branch(b.id);
$function$;

CREATE OR REPLACE FUNCTION public.user_can_access_organization(p_organization_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_super_admin()
    OR EXISTS (SELECT 1 FROM private.assigned_user_branches(auth.uid()) a WHERE a.organization_id=p_organization_id)
  );
$function$;

-- Associate every ordinary account in the admin directory with its primary
-- branch organization; explicit grants are separate and never create admin
-- membership. Keep one directory row per user, including inactive accounts.
CREATE OR REPLACE FUNCTION public.get_super_admin_all_users(p_search text DEFAULT NULL::text)
RETURNS TABLE(user_id uuid, email text, username text, full_name text, role text, is_active boolean, branch_id uuid, branch_name text, org_id uuid, org_name text, created_at timestamp with time zone)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT u.id,u.email,u.username,u.full_name,u.role,u.is_active,u.branch_id,b.name,o.id,o.name,u.created_at
  FROM public.users u
  LEFT JOIN public.branches b ON b.id=u.branch_id
  LEFT JOIN public.organizations o ON o.id=b.organization_id
  WHERE public.is_pos_admin()
    AND (p_search IS NULL OR u.email ILIKE '%'||p_search||'%' OR u.username ILIKE '%'||p_search||'%' OR u.full_name ILIKE '%'||p_search||'%')
  ORDER BY u.created_at DESC;
$function$;

CREATE OR REPLACE FUNCTION public.get_super_admin_tenant_stats()
RETURNS TABLE(organization_id uuid, organization_name text, organization_slug text, is_active boolean, created_at timestamp with time zone, branch_count bigint, user_count bigint, total_branches bigint, active_branches bigint, has_active_subscription boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $function$
  SELECT o.id,o.name,o.slug,o.is_active,o.created_at,
    (SELECT count(*) FROM public.branches b WHERE b.organization_id=o.id),
    (SELECT count(*) FROM public.users u
     WHERE u.role<>'super_admin' AND EXISTS (
       SELECT 1 FROM private.assigned_user_branches(u.id) a WHERE a.organization_id=o.id)),
    (SELECT count(*) FROM public.branches b WHERE b.organization_id=o.id),
    (SELECT count(*) FROM public.branches b WHERE b.organization_id=o.id AND b.is_active),
    EXISTS (SELECT 1 FROM public.branches b JOIN public.branch_subscriptions bs ON bs.branch_id=b.id
      WHERE b.organization_id=o.id AND bs.status='active' AND bs.current_period_ends_at>now())
  FROM public.organizations o WHERE public.is_pos_admin()
  ORDER BY o.created_at DESC;
$function$;

-- Association metadata is not an organization-admin role. Do not broaden the
-- direct organization-table read; branch-only callers use the narrow runtime
-- RPC. Central organization mutations/membership management stay platform-only.
ALTER POLICY organizations_select ON public.organizations
USING (public.is_pos_admin() OR (public.user_can_access_organization(id) AND EXISTS (
  SELECT 1 FROM public.organization_members om WHERE om.organization_id=organizations.id AND om.user_id=(SELECT auth.uid()) AND om.is_active
)));
ALTER POLICY organizations_update ON public.organizations
USING (public.is_pos_admin()) WITH CHECK (public.is_pos_admin());
ALTER POLICY organization_members_insert ON public.organization_members
WITH CHECK (public.is_pos_admin());
ALTER POLICY organization_members_select ON public.organization_members
USING (public.is_pos_admin() OR (user_id=(SELECT auth.uid()) AND public.user_can_access_organization(organization_id)));

-- Remove the membership-only exception from branch settings/feature reads.
ALTER POLICY branch_overrides_select ON public.branch_feature_overrides
USING (public.user_may_access_branch(branch_id));
ALTER POLICY auth_update_branch_settings ON public.branch_settings
USING (public.is_platform_admin() OR (public.can_permission('settings.manage') AND public.user_may_access_branch(branch_id)))
WITH CHECK (public.is_platform_admin() OR (public.can_permission('settings.manage') AND public.user_may_access_branch(branch_id)));

-- A branch settings record cannot be moved to a different branch.
CREATE FUNCTION private.guard_branch_settings_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path=''
AS $function$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'BRANCH_SETTINGS_SCOPE_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_branch_settings_identity() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER branch_settings_identity_immutable BEFORE UPDATE OF branch_id ON public.branch_settings
FOR EACH ROW EXECUTE FUNCTION private.guard_branch_settings_identity();

-- The integration catalog records only branch installations (not API secrets).
-- Branch-only users can manage them iff their actual role grants settings.manage.
-- The existing branch/organization FK guard independently validates every insert.
ALTER POLICY integration_app_read ON public.integration_app_installations
USING (public.is_platform_admin() OR (public.can_permission('settings.manage') AND public.user_may_access_branch(branch_id)));
ALTER POLICY integration_app_insert ON public.integration_app_installations
WITH CHECK (installed_by=auth.uid() AND (public.is_platform_admin() OR
  (public.can_permission('settings.manage') AND public.user_may_access_branch(branch_id))));
ALTER POLICY integration_app_delete ON public.integration_app_installations
USING (public.is_platform_admin() OR (public.can_permission('settings.manage') AND public.user_may_access_branch(branch_id)));

-- Central subscription records may still be read by an existing active member,
-- but a stale membership alone must not authorize an unrelated organization.
ALTER POLICY subscription_events_select ON public.subscription_events
USING (public.is_super_admin() OR (public.user_can_access_organization(tenant_id) AND EXISTS (
  SELECT 1 FROM public.organization_members om WHERE om.organization_id=subscription_events.tenant_id AND om.user_id=auth.uid() AND om.is_active
)));
ALTER POLICY subscriptions_select ON public.subscriptions
USING (public.is_super_admin() OR (public.user_can_access_organization(tenant_id) AND (
  EXISTS (SELECT 1 FROM public.organization_members om WHERE om.organization_id=subscriptions.tenant_id AND om.user_id=auth.uid() AND om.is_active)
  OR EXISTS (SELECT 1 FROM public.branches b WHERE b.organization_id=subscriptions.tenant_id AND b.id=public.get_branch_id())
)));

-- Branch operating records must belong to an accessible branch of the supplied
-- organization. Organization-only records remain platform-admin data.
ALTER POLICY business_records_select ON public.business_records
USING (public.is_super_admin() OR (public.user_may_access_branch(branch_id) AND EXISTS (
  SELECT 1 FROM public.branches b WHERE b.id=business_records.branch_id AND b.organization_id=business_records.organization_id
)));
ALTER POLICY business_records_insert ON public.business_records
WITH CHECK (public.is_super_admin() OR (COALESCE(created_by,auth.uid())=auth.uid() AND public.user_may_access_branch(branch_id) AND EXISTS (
  SELECT 1 FROM public.branches b WHERE b.id=business_records.branch_id AND b.organization_id=business_records.organization_id
)));
ALTER POLICY business_records_update ON public.business_records
USING (public.is_super_admin() OR (public.user_may_access_branch(branch_id) AND EXISTS (
  SELECT 1 FROM public.branches b WHERE b.id=business_records.branch_id AND b.organization_id=business_records.organization_id
)))
WITH CHECK (public.is_super_admin() OR (public.user_may_access_branch(branch_id) AND EXISTS (
  SELECT 1 FROM public.branches b WHERE b.id=business_records.branch_id AND b.organization_id=business_records.organization_id
)));
ALTER POLICY business_records_delete ON public.business_records
USING (public.is_super_admin() OR (public.user_may_access_branch(branch_id) AND EXISTS (
  SELECT 1 FROM public.branches b WHERE b.id=business_records.branch_id AND b.organization_id=business_records.organization_id
)));

COMMIT;
