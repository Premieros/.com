BEGIN;

ALTER TABLE public.dining_areas
  ADD COLUMN floor_drawing jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN floor_drawing_revision integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT dining_areas_floor_drawing_size CHECK (
    jsonb_typeof(floor_drawing) = 'array'
    AND octet_length(floor_drawing::text) <= 30000
    AND floor_drawing_revision >= 0
  );

CREATE OR REPLACE FUNCTION public.floor_plan_save_drawing(
  p_area_id uuid, p_revision integer, p_elements jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE
  v_area public.dining_areas%ROWTYPE;
  v_element jsonb;
  v_kind text;
  v_coordinate text;
  v_revision integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;

  SELECT * INTO v_area
    FROM public.dining_areas a
    WHERE a.id = p_area_id
      AND (public.is_platform_admin() OR (
        public.can_permission('floor_plan.manage') AND public.user_may_access_branch(a.branch_id)
      ))
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED');
  END IF;

  IF p_revision IS NULL OR p_revision < 0 OR jsonb_typeof(p_elements) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FLOOR_DRAWING');
  END IF;
  IF jsonb_array_length(p_elements) > 150 OR octet_length(p_elements::text) > 30000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FLOOR_DRAWING');
  END IF;

  FOR v_element IN SELECT value FROM jsonb_array_elements(p_elements) LOOP
    v_kind := v_element->>'kind';
    IF jsonb_typeof(v_element) IS DISTINCT FROM 'object'
      OR v_kind IS NULL OR v_kind NOT IN ('wall', 'door', 'room', 'aisle', 'label') THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_FLOOR_DRAWING');
    END IF;

    FOREACH v_coordinate IN ARRAY ARRAY['x1', 'y1', 'x2', 'y2'] LOOP
      IF jsonb_typeof(v_element->v_coordinate) IS DISTINCT FROM 'number'
        OR (v_element->>v_coordinate) !~ '^[0-9]{1,4}$'
        OR (v_element->>v_coordinate)::numeric > 5000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_FLOOR_DRAWING');
      END IF;
    END LOOP;

    IF v_kind = 'label' AND (
      jsonb_typeof(v_element->'text') IS DISTINCT FROM 'string'
      OR char_length(btrim(v_element->>'text')) NOT BETWEEN 1 AND 40
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_FLOOR_DRAWING');
    END IF;
  END LOOP;

  -- Retries after a lost response return the saved revision without a second write.
  IF v_area.floor_drawing_revision::bigint = p_revision::bigint + 1 AND v_area.floor_drawing = p_elements THEN
    RETURN jsonb_build_object('success', true, 'revision', v_area.floor_drawing_revision);
  END IF;
  IF v_area.floor_drawing_revision <> p_revision THEN
    RETURN jsonb_build_object('success', false, 'error', 'FLOOR_DRAWING_CHANGED');
  END IF;

  UPDATE public.dining_areas SET
    floor_drawing = p_elements,
    floor_drawing_revision = floor_drawing_revision + 1,
    updated_at = now()
  WHERE id = p_area_id
  RETURNING floor_drawing_revision INTO v_revision;

  RETURN jsonb_build_object('success', true, 'revision', v_revision);
END;
$function$;

REVOKE ALL ON FUNCTION public.floor_plan_save_drawing(uuid,integer,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_plan_save_drawing(uuid,integer,jsonb) TO authenticated;

COMMIT;
