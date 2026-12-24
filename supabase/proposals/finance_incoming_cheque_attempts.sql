-- Disposable candidate only: durable client submit/resolve boundary.
-- A resolution without a recorded operation creates a tombstone, closing
-- that exact UUID against a late network delivery. Never grant internals.
CREATE TABLE private.finance_incoming_cheque_attempts (
  operation_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  instrument_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('receive','clear','return_pending','return_cleared')),
  payload jsonb,
  outcome jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.finance_incoming_cheque_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.finance_incoming_cheque_attempts FROM public,anon,authenticated,service_role;

CREATE FUNCTION public.finance_incoming_cheque_attempt(
  p_operation uuid,p_actor uuid,p_branch uuid,p_instrument uuid,p_action text,p_mode text,p_payload jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Africa/Cairo' AS $$
DECLARE prior private.finance_incoming_cheque_attempts%ROWTYPE;
  event_row private.finance_instrument_events%ROWTYPE;
  result jsonb;
  journal uuid;
  bank_id uuid;
  statement_id uuid;
  v_customer_id uuid;
  v_sale_id uuid;
  posted_state text;
  wanted_event text;
  err_code text;
  err_message text;
BEGIN
  IF auth.uid() IS NULL OR p_actor IS DISTINCT FROM auth.uid()
    OR p_branch IS NULL OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR NOT EXISTS(SELECT 1 FROM public.branches b WHERE b.id=p_branch)
    OR public.can_permission('accounts.view') IS NOT TRUE
    OR public.can_permission('sales.view') IS NOT TRUE
    OR public.can_permission('customers.view') IS NOT TRUE
    OR public.can_permission('accounting.reconciliation.manage') IS NOT TRUE
    OR public.can_permission('accounting.journal.post') IS NOT TRUE
    OR public.can_permission('sales.payment.receive') IS NOT TRUE THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF p_operation IS NULL OR p_instrument IS NULL OR p_operation=p_instrument
    OR p_action IS NULL OR p_action NOT IN ('receive','clear','return_pending','return_cleared')
    OR p_mode IS NULL OR p_mode NOT IN ('submit','resolve')
    OR (p_mode='resolve' AND p_payload IS NOT NULL)
  THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('incoming-cheque-operation:'||p_operation::text,0));
  SELECT * INTO prior FROM private.finance_incoming_cheque_attempts WHERE operation_id=p_operation;
  IF FOUND THEN
    IF (prior.actor_id,prior.branch_id,prior.instrument_id,prior.action) IS DISTINCT FROM (p_actor,p_branch,p_instrument,p_action)
      THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
    IF p_mode='submit' AND prior.outcome->>'status'<>'not_posted' AND prior.payload IS DISTINCT FROM p_payload
      THEN RAISE EXCEPTION 'REQUEST_CONFLICT'; END IF;
    RETURN prior.outcome;
  END IF;

  -- Protect against an old internal writer event or another client's scope.
  -- Do not offer closure for an operation whose history is already recorded
  -- outside the protected gateway.
  IF EXISTS(SELECT 1 FROM private.finance_instrument_events e WHERE e.instrument_id=p_instrument AND e.request_id=p_operation)
    THEN RAISE EXCEPTION 'UNTRACKED_OPERATION_EVIDENCE'; END IF;
  IF EXISTS(SELECT 1 FROM private.finance_instruments i WHERE i.id=p_instrument AND i.branch_id<>p_branch)
    THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF p_action<>'receive' AND NOT EXISTS(
    SELECT 1 FROM private.finance_instruments i JOIN public.sales s
      ON s.id=i.document_id AND s.branch_id=i.branch_id AND s.customer_id=i.party_id
    WHERE i.id=p_instrument AND i.branch_id=p_branch AND i.kind='incoming_cheque'
      AND private.sale_read_visible(s.id,s.branch_id,s.created_at) IS TRUE
      AND private.financial_row_visible(i.id,i.branch_id,i.created_at) IS TRUE
  ) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;

  IF p_mode='resolve' THEN
    result:=jsonb_build_object('status','not_posted','operation_id',p_operation,'branch_id',p_branch,
      'instrument_id',p_instrument,'action',p_action);
    INSERT INTO private.finance_incoming_cheque_attempts(operation_id,actor_id,branch_id,instrument_id,action,payload,outcome)
      VALUES(p_operation,p_actor,p_branch,p_instrument,p_action,NULL,result);
    RETURN result;
  END IF;

  -- All mutations in the following subtransaction either finish together
  -- or roll back. The terminal rejection is then durable for this UUID.
  BEGIN
    IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
    IF p_action='receive' THEN
      PERFORM private.finance_incoming_cheque_require_pilot(p_branch);
      IF NOT (p_payload ?& ARRAY['number','customer_id','sale_id','amount','issued_on','due_on'])
        OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>6
        OR jsonb_typeof(p_payload->'amount')<>'string'
        OR COALESCE(p_payload->>'amount','') !~ '^[0-9]{1,12}[.][0-9]{2}$'
        OR COALESCE(p_payload->>'issued_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR COALESCE(p_payload->>'due_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
      v_customer_id:=(p_payload->>'customer_id')::uuid;
      v_sale_id:=(p_payload->>'sale_id')::uuid;
      IF NOT EXISTS(SELECT 1 FROM public.sales s JOIN public.customers c ON c.id=s.customer_id AND c.branch_id=s.branch_id
        WHERE s.id=v_sale_id AND s.customer_id=v_customer_id AND s.branch_id=p_branch
          AND private.sale_read_visible(s.id,s.branch_id,s.created_at) IS TRUE)
        THEN RAISE EXCEPTION 'DOCUMENT_SCOPE'; END IF;
      journal:=public.finance_incoming_cheque_record(p_instrument,p_operation,p_branch,p_payload->>'number',
        v_customer_id,v_sale_id,(p_payload->>'amount')::numeric,(p_payload->>'issued_on')::date,(p_payload->>'due_on')::date);
      wanted_event:='receive'; posted_state:='pending';
    ELSIF p_action='clear' THEN
      IF NOT (p_payload ? 'bank_id') OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>1
        THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
      bank_id:=(p_payload->>'bank_id')::uuid;
      journal:=public.finance_instrument_clear_cheque(p_instrument,p_operation,bank_id);
      wanted_event:='clear'; posted_state:='cleared';
    ELSIF p_action='return_pending' THEN
      IF NOT (p_payload ? 'reason') OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>1
        THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
      posted_state:=public.finance_instrument_return_pending(p_instrument,p_operation,p_payload->>'reason',current_date);
      wanted_event:='return';
    ELSE
      IF NOT (p_payload ?& ARRAY['statement_line_id','reason']) OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>2
        THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
      statement_id:=(p_payload->>'statement_line_id')::uuid;
      journal:=public.finance_instrument_return_cleared_cheque(p_instrument,p_operation,statement_id,p_payload->>'reason');
      wanted_event:='bank_return'; posted_state:='returned';
    END IF;
    SELECT * INTO event_row FROM private.finance_instrument_events e
      WHERE e.instrument_id=p_instrument AND e.request_id=p_operation
        AND e.actor_id=p_actor AND e.action=wanted_event AND e.state_after=posted_state;
    IF NOT FOUND OR event_row.journal_id IS NULL
      OR (journal IS NOT NULL AND journal IS DISTINCT FROM event_row.journal_id)
      THEN RAISE EXCEPTION 'INSTRUMENT_EVENT_EVIDENCE_MISSING'; END IF;
    result:=jsonb_build_object('status','posted','operation_id',p_operation,'branch_id',p_branch,
      'instrument_id',p_instrument,'action',p_action,'state',event_row.state_after,'journal_id',event_row.journal_id);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS err_code=RETURNED_SQLSTATE,err_message=MESSAGE_TEXT;
    result:=jsonb_build_object('status','rejected','operation_id',p_operation,'branch_id',p_branch,
      'instrument_id',p_instrument,'action',p_action,'error',
      CASE WHEN err_code='P0001' AND err_message ~ '^[A-Z0-9_]{1,80}$' THEN err_message ELSE 'TRANSACTION_FAILED' END);
  END;
  INSERT INTO private.finance_incoming_cheque_attempts(operation_id,actor_id,branch_id,instrument_id,action,payload,outcome)
    VALUES(p_operation,p_actor,p_branch,p_instrument,p_action,p_payload,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb)
FROM public,anon,authenticated,service_role;
