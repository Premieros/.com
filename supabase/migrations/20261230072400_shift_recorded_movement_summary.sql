BEGIN;
-- Prospective additive read-only shift report projection. Preserve legacy metrics and all saved snapshots.
-- Read current shift movement from explicit operations; original sale source remains
-- visible even if it was later archived. Refund VAT is not inferred from a daily or
-- invoice lifetime amount, and missing source rows are explicitly unavailable.
DO $patch$
DECLARE definition text; old text; replacement text;
BEGIN
 definition:=pg_get_functiondef('public.get_shift_closing_report(uuid)'::regprocedure);
 IF md5(definition)<>'605571a8b404eb8bfe0ba0ba8d45fb3f' THEN RAISE EXCEPTION 'Unexpected canonical shift report'; END IF;
 old:='  v_treasury jsonb:=''[]''::jsonb;';
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected report declarations'; END IF;
 definition:=replace(definition,old,old||E'\n  v_recorded_movement jsonb;');
 old:=$old$    'reference_type',op.reference_type,'reference_id',op.reference_id,'created_by',op.created_by,$old$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected refund detail anchor'; END IF;
 definition:=replace(definition,old,$new$    'reference_type',op.reference_type,'reference_id',op.reference_id,'invoice_number',rs.invoice_number,'created_by',op.created_by,$new$);
 old:=$old$  INTO v_return_details
  FROM public.shift_operations op
  LEFT JOIN public.users u ON u.id=op.created_by
  WHERE op.shift_id=p_shift_id AND op.operation_type='refund';$old$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected refund detail source'; END IF;
 definition:=replace(definition,old,$new$  INTO v_return_details
  FROM public.shift_operations op
  LEFT JOIN public.users u ON u.id=op.created_by
  LEFT JOIN public.sales rs ON op.reference_type='refund' AND rs.id=op.reference_id AND rs.branch_id=v_shift.branch_id
  WHERE op.shift_id=p_shift_id AND op.operation_type='refund';

  WITH sale_refs AS MATERIALIZED (
    SELECT DISTINCT op.reference_id id FROM public.shift_operations op
    WHERE op.shift_id=p_shift_id AND op.operation_type='sale' AND op.reference_type='sale'
  ), sale_totals AS (
    SELECT count(*) n, count(s.id) matched, count(*) FILTER(WHERE s.id IS NULL OR s.total IS NULL OR s.tax_amount IS NULL) missing,
      coalesce(sum(s.total),0) total, coalesce(sum(s.tax_amount),0) original_tax,
      coalesce(sum(s.subtotal),0) subtotal,coalesce(sum(s.discount_amount),0) discount
    FROM sale_refs r LEFT JOIN public.sales s ON s.id=r.id AND s.branch_id=v_shift.branch_id
  ), refund_totals AS (
    SELECT count(*) n, coalesce(sum((x->>'amount')::numeric) FILTER(WHERE jsonb_typeof(x->'amount')='number' AND (x->>'amount')::numeric>=0),0) amount,
      count(*) FILTER(WHERE jsonb_typeof(x->'amount') IS DISTINCT FROM 'number' OR (x->>'amount')::numeric<0) missing
    FROM jsonb_array_elements(v_return_details) x
  )
  SELECT jsonb_build_object('source','recorded_shift_operations','sale_count',s.matched,'missing_sale_sources',s.missing,
    'original_sale_subtotal',CASE WHEN s.missing=0 THEN round(s.subtotal,2) END,
    'original_sale_discount',CASE WHEN s.missing=0 THEN round(s.discount,2) END,
    'original_sale_total',CASE WHEN s.missing=0 THEN round(s.total,2) END,
    'original_sale_tax',CASE WHEN s.missing=0 THEN round(s.original_tax,2) END,
    'refund_operation_count',r.n,'missing_refund_amounts',r.missing,
    'recorded_refund_amount',CASE WHEN r.missing=0 THEN round(r.amount,2) END,
    'recorded_net_movement',CASE WHEN s.missing=0 AND r.missing=0 THEN round(s.total-r.amount,2) END,
    'refund_vat',CASE WHEN r.n=0 THEN 0 ELSE NULL END,
    'net_vat',CASE WHEN r.n=0 AND s.missing=0 THEN round(s.original_tax,2) END,
    'refund_vat_status',CASE WHEN r.n=0 THEN 'no_recorded_refunds' ELSE 'unverified' END)
    INTO v_recorded_movement FROM sale_totals s CROSS JOIN refund_totals r;
$new$);
 old:=$old$    'return_details',v_return_details,'users',v_users,'treasury',v_treasury$old$;
 IF (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Unexpected report response'; END IF;
 definition:=replace(definition,old,old||$new$,'recorded_movement_summary',v_recorded_movement$new$);
 EXECUTE definition;
END
$patch$;

COMMIT;
