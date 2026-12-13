-- Keep superseded audit copies out of operational purchase lists/reports, while
-- keeping the source rows and accounting history accessible under existing RLS.
CREATE OR REPLACE FUNCTION public.is_superseded_purchase_revision(public.purchases)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN $1.status = 'returned'
      AND pg_catalog.right($1.invoice_number, 13) =
          '-REV-' || pg_catalog.left(pg_catalog.replace($1.id::text, '-', ''), 8)
    THEN EXISTS (
      SELECT 1 FROM public.purchases AS current_purchase
      WHERE current_purchase.branch_id = $1.branch_id
        AND current_purchase.id <> $1.id
        AND current_purchase.invoice_number = pg_catalog.left($1.invoice_number, -13)
        AND current_purchase.status IN ('completed', 'returned')
    )
    ELSE false
  END;
$function$;

REVOKE ALL ON FUNCTION public.is_superseded_purchase_revision(public.purchases) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_superseded_purchase_revision(public.purchases) TO authenticated, service_role;

-- Support the two scoped lookups without sweeping journal or purchase history.
CREATE INDEX IF NOT EXISTS idx_premier_purchase_revision_lookup
  ON public.purchases (branch_id, invoice_number)
  WHERE status IN ('completed', 'returned');
CREATE INDEX IF NOT EXISTS idx_premier_correction_return_journal_lookup
  ON public.journal_entries (branch_id, reference_number)
  WHERE reference_type = 'purchase_return';

-- The replacement remains atomic: a stock return without a valid GL posting
-- raises before renumbering the original or writing the replacement. Anchor
-- against Premier's own existing insert-time accounting-date contract.
DO $guard$
DECLARE
  def text;
  variable_marker text := '  v_tx_timestamp timestamptz:=now();';
  return_marker text := '  v_return:=public.process_purchase_return(';
  rename_marker text := '  v_revision_number:=';
  before_return text := $before$
  SELECT COALESCE(array_agg(j.id), ARRAY[]::uuid[]) INTO v_prior_return_journals
  FROM public.journal_entries AS j
  WHERE j.branch_id = v_purchase.branch_id
    AND j.reference_type = 'purchase_return'
    AND j.reference_number = v_purchase.invoice_number;

$before$;
  after_return text := $after$
  IF (v_return->>'fully_returned')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'PURCHASE_CORRECTION_INCOMPLETE_RETURN';
  END IF;
  IF COALESCE(v_purchase.total, 0) > COALESCE(v_purchase.returned_amount, 0)
     AND COALESCE((v_return->>'returned_amount')::numeric, 0) <= 0 THEN
    RAISE EXCEPTION 'PURCHASE_CORRECTION_RETURN_AMOUNT_MISSING';
  END IF;
  IF COALESCE((v_return->>'returned_amount')::numeric, 0) > 0 AND NOT EXISTS (
    SELECT 1
    FROM public.journal_entries AS j
    JOIN public.journal_entry_lines AS l ON l.journal_entry_id = j.id
    WHERE j.branch_id = v_purchase.branch_id
      AND j.reference_type = 'purchase_return'
      AND j.reference_number = v_purchase.invoice_number
      AND (j.reference_id IS NULL OR j.reference_id = p_purchase_id)
      AND j.entry_date = v_original_entry_date
      AND j.id <> ALL(v_prior_return_journals)
    GROUP BY j.id
    HAVING SUM(l.debit) = SUM(l.credit) AND SUM(l.debit) > 0
  ) THEN
    RAISE EXCEPTION 'PURCHASE_CORRECTION_RETURN_JOURNAL_MISSING';
  END IF;

$after$;
BEGIN
  def := pg_get_functiondef('public.update_purchase_invoice(uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric,text,text,jsonb)'::regprocedure);
  IF strpos(def, 'v_prior_return_journals') > 0 THEN RETURN; END IF;
  IF (length(def)-length(replace(def,variable_marker,'')))/length(variable_marker) <> 1
    OR (length(def)-length(replace(def,return_marker,'')))/length(return_marker) <> 1
    OR (length(def)-length(replace(def,rename_marker,'')))/length(rename_marker) <> 1
    OR strpos(def, 'if coalesce((v_return->>''success'')::boolean,false) is not true then') = 0
    OR strpos(def, 'app.journal_entry_date_override') = 0
  THEN
    RAISE EXCEPTION 'PURCHASE_CORRECTION_GUARD_SOURCE_DRIFT';
  END IF;
  def := replace(def, variable_marker, variable_marker || E'\n  v_prior_return_journals uuid[];');
  def := replace(def, return_marker, before_return || return_marker);
  def := replace(def, rename_marker, after_return || rename_marker);
  EXECUTE def;
END;
$guard$;
