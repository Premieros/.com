-- Repair execute permissions of existing SECURITY INVOKER public RPC wrappers.
-- Read-only private implementations were reviewed: public active-branch links only;
-- customer support resolves an existing valid QR token and returns only its branch ID.
-- Do not grant the underlying guest_scope helper, table privileges, or write permissions.
grant execute on function qr_private.branch_contact_links(uuid), qr_private.customer_support_qr_branch(text) to anon, authenticated;
