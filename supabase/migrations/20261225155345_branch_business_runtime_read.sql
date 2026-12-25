-- Runtime metadata, not organization membership. Only a user assigned to
-- this particular branch (or the existing platform super admin) can read it.
BEGIN;
CREATE FUNCTION public.get_branch_business_runtime(p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501'; END IF;
  IF p_branch_id IS NULL OR NOT (
    public.is_super_admin() OR (
      public.user_may_access_branch(p_branch_id)
      AND EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id=v_uid AND u.is_active
          AND (u.branch_id=p_branch_id OR EXISTS (
            SELECT 1 FROM public.user_branch_access a
            WHERE a.user_id=u.id AND a.branch_id=p_branch_id
          ))
      )
    )
  ) THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
  SELECT jsonb_build_object('name',o.name,'business_type',o.business_type,'business_profile',o.business_profile)
  INTO v_result
  FROM public.branches b JOIN public.organizations o ON o.id=b.organization_id
  WHERE b.id=p_branch_id AND b.is_active AND o.is_active;
  IF v_result IS NULL THEN RAISE EXCEPTION 'BRANCH_RUNTIME_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_branch_business_runtime(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_branch_business_runtime(uuid) TO authenticated;
COMMIT;
