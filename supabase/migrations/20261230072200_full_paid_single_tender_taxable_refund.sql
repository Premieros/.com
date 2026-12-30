BEGIN;
-- Prospective correction to the first complete paid single-tender refund.
-- Do not alter any saved sale, journal, shift, refund, or inventory movement on installation.
-- Limit to a fully paid ordinary single-tender first full refund; original recorded
-- total is the customer payout, and the original complete journal is reversed.
DO $patch$
DECLARE definition text; old text; replacement text;
BEGIN
 definition:=pg_get_functiondef('public._process_refund_single_core(uuid,jsonb,text)'::regprocedure);
 IF md5(definition)<>'fa8c78f31e7337c8e4a06e4461b84d45' THEN RAISE EXCEPTION 'Unexpected canonical refund function'; END IF;
 old:='  v_fee_refunded numeric(14,2) := 0;';
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected refund declaration'; END IF;
 definition:=replace(definition,old,old||E'\n  v_first_full_paid_ordinary boolean := false;');
 old:=$old$    IF NOT is_pos_admin() AND NOT can_permission('refunds.approve') THEN$old$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected authorized refund lock boundary'; END IF;
 replacement:=$new$    -- Re-read and lock the authorized sale before approval consumption, item validation,
    -- inventory restoration, and the new full-payment decision. Split wrapper already locks it.
    SELECT id, branch_id, warehouse_id, status, total, paid_amount, customer_id, payment_method, invoice_number
      INTO v_sale FROM public.sales WHERE id=p_sale_id AND branch_id=v_sale.branch_id FOR UPDATE;
    IF v_sale.id IS NULL THEN RETURN jsonb_build_object('success',false,'error','BRANCH_MISMATCH'); END IF;
    IF v_sale.status='returned' THEN RETURN jsonb_build_object('success',false,'error','ALREADY_RETURNED'); END IF;
$new$;
 definition:=replace(definition,old,replacement||E'\n'||old);
 old:='    -- ===== REFUND + RESTOCK PHASE =====';
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected refund inventory boundary'; END IF;
 replacement:=$new$    SELECT COALESCE(s.refunded_amount,0)=0 AND s.total>0 AND s.paid_amount=s.total
      AND COALESCE(s.delivery_fee_amount,0)=0 AND s.payment_method IN ('cash','card')
      AND NOT EXISTS(SELECT 1 FROM public.sale_payments sp WHERE sp.sale_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM public.sale_items si WHERE si.sale_id=s.id
         AND (COALESCE(si.refunded_quantity,0)<>0 OR COALESCE(si.refunded_amount,0)<>0))
      INTO v_first_full_paid_ordinary FROM public.sales s WHERE s.id=p_sale_id;
$new$;
 definition:=replace(definition,old,replacement||E'\n'||old);
 old:=$old$    IF v_all_refunded AND v_sale_fee>0 THEN
      SELECT GREATEST(total-COALESCE(refunded_amount,0),0) INTO v_refund_total
      FROM public.sales WHERE id=p_sale_id;
      v_fee_refunded:=LEAST(v_sale_fee,v_refund_total);
    END IF;$old$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected refund total anchor'; END IF;
 definition:=replace(definition,old,old||E'\n'||$new$    IF v_all_refunded AND v_first_full_paid_ordinary THEN
      v_refund_total:=round(v_sale.total,2);
    END IF;$new$);
 old:=$old$        v_ratio := round((v_refund_total-v_fee_refunded) / GREATEST(COALESCE(v_sale.total, 0)-v_sale_fee, 1), 6);$old$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected refund ratio'; END IF;
 definition:=replace(definition,old,$new$        v_ratio := CASE WHEN v_all_refunded AND v_first_full_paid_ordinary THEN 1
          ELSE round((v_refund_total-v_fee_refunded) / GREATEST(COALESCE(v_sale.total, 0)-v_sale_fee, 1), 6) END;$new$);
 EXECUTE definition;
END
$patch$;

COMMIT;
