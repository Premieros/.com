-- Avoid computing live table occupancy for the browse-only catalog.
-- Reuse the existing token validation, published products and branch isolation.
CREATE OR REPLACE FUNCTION qr_private.menu_core_scoped(p_token text,p_include_tables boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE t public.dining_tables; result jsonb; v_branch_link boolean:=false;
BEGIN
  IF p_token IS NULL OR length(p_token) <> 64 THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  SELECT d.* INTO t FROM public.dining_tables d
    JOIN qr_private.table_links l ON l.table_id=d.id
    JOIN public.branches b ON b.id=d.branch_id
    WHERE l.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
      AND l.enabled AND l.branch_id=d.branch_id AND d.is_active AND b.is_active;
  IF t.id IS NULL THEN
    SELECT d.* INTO t FROM qr_private.branch_qr_links bl
    JOIN public.branches b ON b.id=bl.branch_id AND b.is_active
    JOIN LATERAL (
      SELECT * FROM public.dining_tables
      WHERE branch_id=bl.branch_id
      ORDER BY (id=bl.anchor_table_id) DESC,is_active DESC,id LIMIT 1
    ) d ON true
    WHERE bl.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
    v_branch_link:=t.id IS NOT NULL;
  END IF;
  IF t.id IS NULL THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  IF NOT COALESCE((SELECT enabled FROM qr_private.branch_settings WHERE branch_id=t.branch_id),true) THEN RAISE EXCEPTION 'QR_DISABLED'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'description',p.description,
    'price',round(p.sale_price,2),'image_url',p.image_url,'category_id',p.category_id,'category_name',c.name) ORDER BY p.name),'[]') INTO result
    FROM public.products p JOIN qr_private.menu_products m ON m.product_id=p.id AND m.branch_id=p.branch_id
    LEFT JOIN public.categories c ON c.id=p.category_id AND c.branch_id=p.branch_id
    WHERE p.branch_id=t.branch_id AND p.is_active AND p.sale_price>=0
      AND NOT EXISTS(SELECT 1 FROM public.product_modifier_group_products gp JOIN public.product_modifier_groups g ON g.id=gp.group_id
        WHERE gp.product_id=p.id AND gp.branch_id=t.branch_id AND g.branch_id=t.branch_id AND g.is_active AND g.min_selections>0);
  RETURN jsonb_build_object('table_name',CASE WHEN v_branch_link THEN 'اختر طاولتك' ELSE t.name END,'table_id',CASE WHEN v_branch_link THEN NULL ELSE t.id END,'products',result,
    'branch_name',(SELECT name FROM public.branches WHERE id=t.branch_id),
    'appearance',COALESCE((SELECT appearance FROM qr_private.branch_settings WHERE branch_id=t.branch_id),'{}'::jsonb),
    'currency',COALESCE(NULLIF((SELECT currency FROM public.branch_settings WHERE branch_id=t.branch_id),''),'ج.م'),
    'tables',CASE WHEN p_include_tables THEN qr_private.tables(t.branch_id) ELSE NULL END);
END $function$;
REVOKE ALL ON FUNCTION qr_private.menu_core_scoped(text,boolean) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION qr_private.menu_core(p_token text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT qr_private.menu_core_scoped(p_token,true);
$function$;

CREATE OR REPLACE FUNCTION qr_private.public_catalog(p_token text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT qr_private.menu_core_scoped(p_token,false) - ARRAY['tables','table_id','table_name']::text[];
$function$;

-- Existing wrappers and their grants remain unchanged.
