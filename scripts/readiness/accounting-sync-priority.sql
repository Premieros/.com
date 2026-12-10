-- ERP-007 internal reviewer inventory: read-only, do not expose via browser/API.
-- Run only by an authorized database operator in a read-only transaction.
-- Output contains account/tenant identifiers and must remain internal.
-- READY means a planning candidate, never approval or authority to write.
WITH usage AS (
 SELECT l.account_id,count(*) posted_lines
 FROM public.journal_entry_lines l
 JOIN public.journal_entries j ON j.id=l.journal_entry_id
 JOIN public.chart_of_accounts a ON a.id=l.account_id AND a.branch_id=j.branch_id
 WHERE upper(j.posting_status)='POSTED'
 GROUP BY l.account_id
), candidates AS MATERIALIZED (
 SELECT h.branch_account_id,h.current_organization_id organization_id,h.branch_id,
  a.code,h.mapping_status,coalesce(u.posted_lines,0) posted_lines,
  (a.code=btrim(a.code) AND a.code<>'' AND a.code=upper(a.code)) code_valid,
  EXISTS(SELECT 1 FROM private.organization_account_sync_requests_v2 r
    WHERE r.branch_account_id=a.id AND r.status='PENDING') has_pending_request,
  private.organization_account_sync_plan_v2(a.id) plan
 FROM private.organization_account_link_health_v2 h
 JOIN public.chart_of_accounts a ON a.id=h.branch_account_id
 LEFT JOIN usage u ON u.account_id=a.id
 WHERE h.mapping_status<>'MAPPED_OK'
), review AS (
 SELECT branch_account_id,organization_id,branch_id,code,mapping_status,posted_lines,
  code_valid,has_pending_request,plan->>'status' plan_status,plan->>'operation' operation,
  (plan->'snapshot'->>'master_id' IS NOT NULL) existing_master,
  CASE WHEN posted_lines>0 THEN 1 ELSE 2 END review_priority,
  CASE
   WHEN has_pending_request THEN 'REVIEW_EXISTING_REQUEST'
   WHEN code_valid IS DISTINCT FROM true OR plan->>'status' IS DISTINCT FROM 'READY'
    OR coalesce(plan->>'operation','') NOT IN ('LINK_NEW','REFRESH_LABELS') THEN 'MANUAL_REVIEW'
   ELSE 'ELIGIBLE_TO_PROPOSE'
  END next_review_step
 FROM candidates
)
SELECT * FROM review ORDER BY review_priority,posted_lines DESC,organization_id,branch_id,code,branch_account_id
