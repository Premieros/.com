-- Membership lifecycle and identity are administered, not edited from a
-- member's profile. Keep existing reads, provisioning and trusted service
-- paths unchanged; do not change any membership data.
ALTER POLICY organization_members_update ON public.organization_members
  TO authenticated
  USING ((SELECT public.is_pos_admin()))
  WITH CHECK ((SELECT public.is_pos_admin()));
