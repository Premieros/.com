-- ERP-007: aggregate-only reconciliation of original journal lines,
-- immutable capture evidence, and current organization account mappings.
-- The original branch journal is still the operational accounting authority.
WITH source_lines AS (
 SELECT l.id,l.journal_entry_id,l.account_id,l.debit,l.credit,
  j.branch_id,b.organization_id,upper(j.posting_status) posting_status
 FROM public.journal_entry_lines l
 LEFT JOIN public.journal_entries j ON j.id=l.journal_entry_id
 LEFT JOIN public.branches b ON b.id=j.branch_id
), current_links AS (
 SELECT a.id account_id,k.branch_account_id linked_id,k.organization_account_id,
  (b.organization_id IS NULL OR k.branch_id IS DISTINCT FROM a.branch_id
   OR k.organization_id IS DISTINCT FROM b.organization_id
   OR o.id IS NULL OR o.organization_id IS DISTINCT FROM b.organization_id) scope_mismatch,
  (a.code,a.name,a.name_en,a.account_type,a.is_system,a.is_active)
    IS DISTINCT FROM (o.code,o.name,o.name_en,o.account_type,o.is_system,o.is_active) definition_mismatch
 FROM public.chart_of_accounts a
 LEFT JOIN public.branches b ON b.id=a.branch_id
 LEFT JOIN private.organization_account_branch_links_v2 k ON k.branch_account_id=a.id
 LEFT JOIN private.organization_accounts_v2 o ON o.id=k.organization_account_id
), compared AS (
 SELECT s.*,e.journal_line_id,e.mapping_status,
  (s.organization_id IS NULL OR
   (e.journal_entry_id,e.branch_id,e.organization_id,e.branch_account_id,e.debit,e.credit)
    IS DISTINCT FROM (s.journal_entry_id,s.branch_id,s.organization_id,s.account_id,s.debit,s.credit)) evidence_mismatch,
  (a.branch_id IS DISTINCT FROM s.branch_id OR a.id IS NULL) account_scope_mismatch,
  k.linked_id,k.scope_mismatch,k.definition_mismatch
 FROM source_lines s
 LEFT JOIN private.organization_journal_line_evidence_v2 e ON e.journal_line_id=s.id
 LEFT JOIN public.chart_of_accounts a ON a.id=s.account_id
 LEFT JOIN current_links k ON k.account_id=s.account_id
)
SELECT
 (SELECT count(*) FROM source_lines) journal_lines,
 (SELECT count(*) FROM private.organization_journal_line_evidence_v2) evidence_rows,
 (SELECT count(*) FROM compared WHERE journal_line_id IS NULL) missing_evidence,
 (SELECT count(*) FROM private.organization_journal_line_evidence_v2 e LEFT JOIN source_lines s ON s.id=e.journal_line_id WHERE s.id IS NULL) orphan_evidence,
 (SELECT count(*) FROM compared WHERE journal_line_id IS NOT NULL AND evidence_mismatch) mismatched_evidence,
 (SELECT count(*) FROM compared WHERE account_scope_mismatch) journal_account_scope_mismatches,
 (SELECT count(*) FROM current_links) branch_accounts,
 (SELECT count(*) FROM private.organization_accounts_v2) organization_accounts,
 (SELECT count(*) FROM private.organization_account_branch_links_v2) account_links,
 (SELECT count(*) FROM current_links WHERE linked_id IS NULL) unlinked_accounts,
 (SELECT count(*) FROM current_links WHERE linked_id IS NOT NULL AND scope_mismatch) link_scope_mismatches,
 (SELECT count(*) FROM current_links WHERE linked_id IS NOT NULL AND definition_mismatch) link_definition_mismatches,
 (SELECT count(*) FROM compared WHERE posting_status='POSTED') posted_lines,
 (SELECT count(*) FROM compared WHERE posting_status='POSTED' AND mapping_status='UNMAPPED_AT_POSTING') posted_unmapped_at_capture,
 (SELECT count(*) FROM compared WHERE posting_status='POSTED' AND (linked_id IS NULL OR scope_mismatch OR definition_mismatch)) posted_without_valid_current_mapping,
 (SELECT count(DISTINCT account_id) FROM compared WHERE posting_status='POSTED') used_posted_accounts,
 (SELECT count(DISTINCT account_id) FROM compared WHERE posting_status='POSTED' AND (linked_id IS NULL OR scope_mismatch OR definition_mismatch)) used_posted_accounts_without_valid_mapping,
 (SELECT count(*) FROM compared WHERE posting_status='POSTED' AND mapping_status='UNMAPPED_AT_POSTING' AND linked_id IS NOT NULL AND NOT scope_mismatch AND NOT definition_mismatch) posted_unmapped_capture_now_validly_linked;
