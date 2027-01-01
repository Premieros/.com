-- STAGE D TEST ONLY: bounded, server-recorded modifier labels in existing authorized customer history.
DO $candidate$
DECLARE
  d text;
  anchor text := $anchor$              ) ORDER BY item.ordinality), '[]'::jsonb)$anchor$;
  replacement text := $replacement$              ) || CASE WHEN jsonb_typeof(item.value->'modifiers_snapshot')='array' THEN
                CASE WHEN jsonb_array_length(item.value->'modifiers_snapshot')>0 THEN jsonb_build_object('modifiers_snapshot',
                  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'group_name',left(coalesce(opt.value->>'group_name',''),120),
                    'group_name_en',left(coalesce(opt.value->>'group_name_en',''),120),
                    'option_name',left(coalesce(opt.value->>'option_name',''),120),
                    'option_name_en',left(coalesce(opt.value->>'option_name_en',''),120)
                  ) ORDER BY opt.ordinality),'[]'::jsonb)
                   FROM jsonb_array_elements(item.value->'modifiers_snapshot') WITH ORDINALITY opt(value,ordinality)
                   WHERE opt.ordinality<=30 AND jsonb_typeof(opt.value)='object'))
                ELSE '{}'::jsonb END ELSE '{}'::jsonb END ORDER BY item.ordinality), '[]'::jsonb)$replacement$;
BEGIN
  d:=pg_get_functiondef('qr_private.branch_customer_history(uuid)'::regprocedure);
  IF length(d)-length(replace(d,anchor,''))<>length(anchor) THEN
    RAISE EXCEPTION 'QR history candidate source drift';
  END IF;
  EXECUTE replace(d,anchor,replacement);
END $candidate$;
