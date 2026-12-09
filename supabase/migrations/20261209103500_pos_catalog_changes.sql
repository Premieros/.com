-- Keep only the most recent change per catalog entity and branch.
CREATE TABLE IF NOT EXISTS public.pos_catalog_revisions (
  branch_id uuid PRIMARY KEY,
  revision bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS public.pos_catalog_changes (
  branch_id uuid NOT NULL,
  entity text NOT NULL CHECK (entity IN ('products', 'categories')),
  item_id uuid NOT NULL,
  revision bigint NOT NULL,
  PRIMARY KEY (branch_id, entity, item_id)
);
CREATE INDEX IF NOT EXISTS pos_catalog_changes_by_revision
  ON public.pos_catalog_changes(branch_id, revision);
ALTER TABLE public.pos_catalog_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_catalog_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_catalog_revisions, public.pos_catalog_changes FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_pos_catalog_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_old_branch uuid;
  v_new_branch uuid;
  v_old_id uuid;
  v_new_id uuid;
  v_change record;
  v_revision bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_old_branch := OLD.branch_id; v_old_id := OLD.id; END IF;
  IF TG_OP <> 'DELETE' THEN v_new_branch := NEW.branch_id; v_new_id := NEW.id; END IF;
  FOR v_change IN
    SELECT DISTINCT branch_id, item_id
    FROM (VALUES (v_old_branch, v_old_id), (v_new_branch, v_new_id)) c(branch_id,item_id)
    WHERE branch_id IS NOT NULL ORDER BY branch_id, item_id
  LOOP
    -- Updating a branch counter serializes revisions in commit order for that branch.
    INSERT INTO public.pos_catalog_revisions(branch_id, revision) VALUES (v_change.branch_id, 1)
    ON CONFLICT (branch_id) DO UPDATE SET revision = pos_catalog_revisions.revision + 1
    RETURNING revision INTO v_revision;
    INSERT INTO public.pos_catalog_changes(branch_id, entity, item_id, revision)
    VALUES(v_change.branch_id, TG_TABLE_NAME, v_change.item_id, v_revision)
    ON CONFLICT (branch_id, entity, item_id) DO UPDATE SET revision = EXCLUDED.revision;
  END LOOP;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.record_pos_catalog_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_pos_product_change ON public.products;
CREATE TRIGGER record_pos_product_change AFTER INSERT OR UPDATE OR DELETE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.record_pos_catalog_change();
DROP TRIGGER IF EXISTS record_pos_category_change ON public.categories;
CREATE TRIGGER record_pos_category_change AFTER INSERT OR UPDATE OR DELETE ON public.categories
FOR EACH ROW EXECUTE FUNCTION public.record_pos_catalog_change();

CREATE OR REPLACE FUNCTION public.get_pos_catalog_changes(p_branch_id uuid, p_after_revision bigint)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH allowed AS (
    SELECT COALESCE(r.revision, 0) AS revision
    FROM (SELECT p_branch_id AS branch_id) b
    LEFT JOIN public.pos_catalog_revisions r USING (branch_id)
    WHERE auth.uid() IS NOT NULL
      AND b.branch_id IS NOT NULL
      AND public.user_may_access_branch(b.branch_id) IS TRUE
      AND public.can_permission('pos.view') IS TRUE
  ), changes AS MATERIALIZED (
    SELECT c.entity, c.item_id
    FROM allowed a
    JOIN public.pos_catalog_changes c ON c.branch_id = p_branch_id
      AND c.revision > p_after_revision AND p_after_revision BETWEEN 0 AND a.revision
    ORDER BY c.revision
    LIMIT 301
  ), summary AS (
    SELECT a.revision, p_after_revision IS NULL OR p_after_revision NOT BETWEEN 0 AND a.revision
      OR (SELECT count(*) FROM changes) > 300 AS full_snapshot
    FROM allowed a
  )
  SELECT jsonb_build_object(
    'revision', s.revision::text,
    'full_snapshot', s.full_snapshot,
    'changes', CASE WHEN s.full_snapshot THEN '[]'::jsonb ELSE (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'entity', c.entity, 'id', c.item_id,
        'record', CASE WHEN c.entity = 'products' THEN to_jsonb(p) ELSE to_jsonb(cat) END
      )), '[]'::jsonb)
      FROM changes c
      LEFT JOIN public.products p ON c.entity = 'products' AND p.id = c.item_id
        AND p.branch_id = p_branch_id AND p.is_active
      LEFT JOIN public.categories cat ON c.entity = 'categories' AND cat.id = c.item_id
        AND cat.branch_id = p_branch_id
    ) END
  )
  FROM summary s;
$function$;

REVOKE ALL ON FUNCTION public.get_pos_catalog_changes(uuid, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_catalog_changes(uuid, bigint) TO authenticated;
NOTIFY pgrst, 'reload schema';
