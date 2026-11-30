-- Restore only the private routines required by existing security-invoker RPC wrappers.
-- The write/settings routines retain their existing auth.uid(), branch and website.edit checks.
grant execute on function qr_private.branch_website_content_settings(uuid), qr_private.branch_website_content_save(uuid,jsonb,integer) to authenticated;
-- Already exposed by the public read-only RPC; returns published content for active branches only.
grant execute on function qr_private.branch_website_content_public(uuid) to anon, authenticated;
