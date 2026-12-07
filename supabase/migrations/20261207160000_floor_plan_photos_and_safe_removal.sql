BEGIN;

ALTER TABLE public.dining_areas ADD COLUMN floor_background jsonb;

CREATE TABLE public.dining_area_backgrounds (
  area_id uuid PRIMARY KEY REFERENCES public.dining_areas(id) ON DELETE CASCADE,
  revision uuid NOT NULL,
  image_data text NOT NULL CHECK (octet_length(image_data) <= 600000)
);

ALTER TABLE public.dining_area_backgrounds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dining_area_backgrounds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dining_area_backgrounds TO authenticated;

CREATE POLICY dining_area_background_read ON public.dining_area_backgrounds
FOR SELECT TO authenticated USING (EXISTS (
  SELECT 1 FROM public.dining_areas a
  WHERE a.id = dining_area_backgrounds.area_id AND public.user_may_access_branch(a.branch_id)
));

CREATE OR REPLACE FUNCTION public.floor_plan_set_background(
  p_area_id uuid, p_expected_revision uuid, p_image text, p_width integer, p_height integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE
  v_area public.dining_areas%ROWTYPE;
  v_background jsonb;
  v_revision uuid;
BEGIN
  SELECT * INTO v_area FROM public.dining_areas a WHERE a.id = p_area_id
    AND auth.uid() IS NOT NULL
    AND (public.is_platform_admin() OR (public.can_permission('floor_plan.manage') AND public.user_may_access_branch(a.branch_id)))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED'); END IF;

  IF v_area.floor_background->>'revision' IS DISTINCT FROM p_expected_revision::text THEN
    RETURN jsonb_build_object('success', false, 'error', 'FLOOR_BACKGROUND_CHANGED');
  END IF;

  IF p_image IS NULL THEN
    DELETE FROM public.dining_area_backgrounds WHERE area_id = p_area_id;
  ELSE
    IF p_width IS NULL OR p_height IS NULL OR p_width NOT BETWEEN 1 AND 1000 OR p_height NOT BETWEEN 1 AND 1000
       OR octet_length(p_image) > 600000 OR p_image NOT LIKE 'data:image/jpeg;base64,/9j/%' THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_FLOOR_BACKGROUND');
    END IF;
    v_revision := gen_random_uuid();
    v_background := jsonb_build_object('revision', v_revision, 'width', p_width, 'height', p_height);
    INSERT INTO public.dining_area_backgrounds(area_id, revision, image_data) VALUES (p_area_id, v_revision, p_image)
    ON CONFLICT (area_id) DO UPDATE SET revision = EXCLUDED.revision, image_data = EXCLUDED.image_data;
  END IF;
  UPDATE public.dining_areas SET floor_background = v_background, updated_at = now() WHERE id = p_area_id;
  RETURN jsonb_build_object('success', true, 'background', v_background);
END;
$function$;

CREATE OR REPLACE FUNCTION public.floor_plan_archive_table(p_table_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE v_table public.dining_tables%ROWTYPE;
BEGIN
  SELECT * INTO v_table FROM public.dining_tables t WHERE t.id = p_table_id
    AND auth.uid() IS NOT NULL
    AND (public.is_platform_admin() OR (public.can_permission('floor_plan.manage') AND public.user_may_access_branch(t.branch_id)))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED'); END IF;
  IF NOT v_table.is_active THEN RETURN jsonb_build_object('success', true); END IF;
  IF EXISTS (SELECT 1 FROM public.dining_areas a WHERE a.id = v_table.area_id AND a.is_default) THEN
    RETURN jsonb_build_object('success', false, 'error', 'DEFAULT_TABLE_COUNT_ONLY');
  END IF;
  IF v_table.status IN ('occupied', 'reserved') OR EXISTS (
    SELECT 1 FROM public.orders o WHERE o.table_id = p_table_id AND o.status IN ('open','held')
  ) OR EXISTS (
    SELECT 1 FROM qr_private.requests r WHERE r.branch_id = v_table.branch_id AND r.status = 'pending'
      AND p_table_id IN (r.table_id, r.requested_table_id, r.assigned_table_id)
  ) THEN RETURN jsonb_build_object('success', false, 'error', 'FLOOR_TABLE_IN_USE'); END IF;

  -- Preserve billed orders, sales and historical references.
  UPDATE public.dining_tables SET is_active = false, updated_at = now() WHERE id = p_table_id;
  RETURN jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.floor_plan_remove_custom_area(p_area_id uuid, p_keep_tables boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE
  v_area public.dining_areas%ROWTYPE;
  v_count integer;
BEGIN
  SELECT * INTO v_area FROM public.dining_areas a WHERE a.id = p_area_id
    AND auth.uid() IS NOT NULL
    AND (public.is_platform_admin() OR (public.can_permission('floor_plan.manage') AND public.user_may_access_branch(a.branch_id)))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED'); END IF;
  IF v_area.is_default THEN RETURN jsonb_build_object('success', false, 'error', 'DEFAULT_AREA_FIXED'); END IF;
  SELECT count(*) INTO v_count FROM public.dining_tables t WHERE t.area_id = p_area_id AND t.is_active;
  IF v_count > 0 AND p_keep_tables IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'AREA_HAS_TABLES', 'tables', v_count);
  END IF;

  -- The area foreign key sets area_id to NULL. Table and order IDs are preserved.
  DELETE FROM public.dining_areas WHERE id = p_area_id;
  RETURN jsonb_build_object('success', true, 'tables', v_count);
EXCEPTION WHEN foreign_key_violation THEN
  RETURN jsonb_build_object('success', false, 'error', 'AREA_HAS_REFERENCES');
END;
$function$;

REVOKE ALL ON FUNCTION public.floor_plan_set_background(uuid,uuid,text,integer,integer),
  public.floor_plan_archive_table(uuid), public.floor_plan_remove_custom_area(uuid,boolean)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_plan_set_background(uuid,uuid,text,integer,integer),
  public.floor_plan_archive_table(uuid), public.floor_plan_remove_custom_area(uuid,boolean) TO authenticated;

COMMIT;
