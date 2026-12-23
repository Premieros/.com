-- Isolated current-amount collection selector. No runtime grants.
-- The canonical collection writer remains authoritative under invoice locks.
CREATE FUNCTION public.finance_incoming_cheque_collectible_invoices(
  p_branch uuid,p_party uuid,p_after_created_at timestamptz DEFAULT NULL,p_after_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_branch IS NULL OR p_party IS NULL
    OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR public.can_permission('accounts.view') IS NOT TRUE
    OR public.can_permission('sales.view') IS NOT TRUE
    OR public.can_permission('sales.payment.receive') IS NOT TRUE
    OR NOT EXISTS(SELECT 1 FROM public.customers c WHERE c.id=p_party AND c.branch_id=p_branch)
  THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN RAISE EXCEPTION 'INVALID_CURSOR'; END IF;
  WITH allocations AS (
    SELECT i.document_id,sum(i.amount) AS allocated
    FROM private.finance_instruments i
    WHERE i.branch_id=p_branch AND i.party_id=p_party AND i.kind='incoming_cheque'
      AND i.state IN ('pending','cleared') AND i.recognition_journal_id IS NOT NULL
    GROUP BY i.document_id
  ), source AS (
    SELECT s.id,s.invoice_number::text,s.created_at,
      round(COALESCE(s.paid_amount,0),2)::text AS native_paid,
      round(COALESCE(a.allocated,0),2)::text AS instrument_paid,
      round(s.total-COALESCE(s.paid_amount,0)-COALESCE(s.refunded_amount,0)-COALESCE(a.allocated,0),2)::text AS open_amount
    FROM public.sales s
    LEFT JOIN allocations a ON a.document_id=s.id
    WHERE s.branch_id=p_branch AND s.customer_id=p_party AND s.status<>'returned'
      AND private.sale_read_visible(s.id,s.branch_id,s.created_at) IS TRUE
      AND round(s.total-COALESCE(s.paid_amount,0)-COALESCE(s.refunded_amount,0)-COALESCE(a.allocated,0),2)>0
      AND (p_after_created_at IS NULL OR (s.created_at,s.id)>(p_after_created_at,p_after_id))
    ORDER BY s.created_at,s.id LIMIT 21
  ), page AS (
    SELECT id,invoice_number,created_at,native_paid,instrument_paid,open_amount,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
    FROM source ORDER BY created_at,id LIMIT 20
  )
  SELECT jsonb_build_object('branch_id',p_branch,'party_id',p_party,
    'has_more',(SELECT count(*)>20 FROM source),
    'next_cursor',CASE WHEN (SELECT count(*)>20 FROM source) THEN
      (SELECT jsonb_build_object('created_at',cursor_created_at,'id',id) FROM page ORDER BY created_at DESC,id DESC LIMIT 1)
      ELSE NULL END,
    'rows',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'invoice_number',invoice_number,
      'branch_id',p_branch,'party_id',p_party,'created_at',cursor_created_at,
      'native_paid',native_paid,'instrument_paid',instrument_paid,'open_amount',open_amount)
      ORDER BY created_at,id) FROM page),'[]'::jsonb))
  INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_incoming_cheque_collectible_invoices(uuid,uuid,timestamptz,uuid)
FROM public,anon,authenticated,service_role;

-- Customer choices use the exact same branch and receipt permissions.
-- No phone, email, account balance, or other personal data is returned.
CREATE FUNCTION public.finance_incoming_cheque_customers(p_branch uuid,p_after_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_branch IS NULL
    OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR public.can_permission('accounts.view') IS NOT TRUE
    OR public.can_permission('customers.view') IS NOT TRUE
    OR public.can_permission('sales.view') IS NOT TRUE
    OR public.can_permission('sales.payment.receive') IS NOT TRUE
    OR public.can_permission('accounting.reconciliation.manage') IS NOT TRUE
    OR public.can_permission('accounting.journal.post') IS NOT TRUE
  THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  WITH source AS (
    SELECT c.id,c.name FROM public.customers c
    WHERE c.branch_id=p_branch AND (p_after_id IS NULL OR c.id>p_after_id)
    ORDER BY c.id LIMIT 21
  ), page AS (SELECT id,name FROM source ORDER BY id LIMIT 20)
  SELECT jsonb_build_object('branch_id',p_branch,
    'has_more',(SELECT count(*)>20 FROM source),
    'next_id',CASE WHEN (SELECT count(*)>20 FROM source) THEN
      (SELECT id FROM page ORDER BY id DESC LIMIT 1) ELSE NULL END,
    'rows',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'branch_id',p_branch,'name',name)
      ORDER BY id) FROM page),'[]'::jsonb)) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_incoming_cheque_customers(uuid,uuid)
FROM public,anon,authenticated,service_role;

-- Current position only: not an historical invoice snapshot or tender.
-- Exact bounded sale IDs; if any row is missing or out of scope, fail the batch.
CREATE FUNCTION public.finance_incoming_cheque_sale_positions(p_branch uuid,p_sales uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; visible_count integer;
BEGIN
  IF auth.uid() IS NULL OR p_branch IS NULL
    OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR public.can_permission('sales.view') IS NOT TRUE
  THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF p_sales IS NULL OR cardinality(p_sales) NOT BETWEEN 1 AND 20
    OR array_position(p_sales,NULL) IS NOT NULL
    OR (SELECT count(DISTINCT x) FROM unnest(p_sales) x)<>cardinality(p_sales)
  THEN RAISE EXCEPTION 'INVALID_SALE_IDS'; END IF;
  WITH visible AS (
    SELECT s.id,s.total,coalesce(s.paid_amount,0) native_paid,
      coalesce(s.refunded_amount,0) refunded,
      coalesce((SELECT sum(i.amount) FROM private.finance_instruments i
        WHERE i.branch_id=p_branch AND i.document_id=s.id AND i.party_id=s.customer_id
          AND i.kind='incoming_cheque' AND i.state IN ('pending','cleared')
          AND i.recognition_journal_id IS NOT NULL),0) allocated
    FROM public.sales s WHERE s.branch_id=p_branch AND s.id=ANY(p_sales)
      AND NOT s.is_archived AND private.sale_read_visible(s.id,s.branch_id,s.created_at) IS TRUE
  )
  SELECT count(*)::integer,jsonb_build_object('branch_id',p_branch,
    'position_date',public.history_business_date(),
    'rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'branch_id',p_branch,
      'total',round(total,2)::text,'native_paid',round(native_paid,2)::text,
      'refunded',round(refunded,2)::text,'instrument_paid',round(allocated,2)::text,
      'effective_paid',round(native_paid+allocated,2)::text,
      'open_amount',round(greatest(total-native_paid-refunded-allocated,0),2)::text)
      ORDER BY id),'[]'::jsonb)) INTO visible_count,result FROM visible;
  IF visible_count<>cardinality(p_sales) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_incoming_cheque_sale_positions(uuid,uuid[])
FROM public,anon,authenticated,service_role;
