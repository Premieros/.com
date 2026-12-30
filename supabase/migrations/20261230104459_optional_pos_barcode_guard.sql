-- Branch-scoped POS sellable-code registry. No code/backfill or branch activation
-- at install. Historical duplicates must be reviewed before explicit opt-in.
CREATE TABLE IF NOT EXISTS private.pos_barcode_branch_opt_in (
 branch_id uuid PRIMARY KEY REFERENCES public.branches(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 enabled_at timestamptz, enabled_by uuid, disabled_at timestamptz
);
CREATE TABLE IF NOT EXISTS private.pos_barcode_registry (
 branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
 code text NOT NULL, product_owner uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(branch_id,code)
);
ALTER TABLE private.pos_barcode_branch_opt_in ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.pos_barcode_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.pos_barcode_branch_opt_in,private.pos_barcode_registry FROM PUBLIC,anon,authenticated;
CREATE FUNCTION private.pos_barcode_normalize(v text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $f$
 SELECT nullif(translate(btrim(v,E' \t\n\r\v\f'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),'');
$f$;
CREATE FUNCTION private.pos_barcode_lock_branch(b uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $f$
BEGIN
 IF b IS NULL THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('premier:barcode-import:'||b::text,0));
 -- Use an actual private MVCC marker. A stale REPEATABLE READ snapshot must
 -- fail serialization after enrollment, not silently observe disabled/absent.
 PERFORM 1 FROM public.branches WHERE id=b FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO private.pos_barcode_branch_opt_in(branch_id,enabled) VALUES(b,false) ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.pos_barcode_branch_opt_in WHERE branch_id=b FOR UPDATE;
END $f$;
CREATE FUNCTION private.pos_barcode_enabled(b uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $f$
 SELECT EXISTS(SELECT FROM private.pos_barcode_branch_opt_in WHERE branch_id=b AND enabled);
$f$;
CREATE FUNCTION private.pos_barcode_reserve(b uuid,c text,p uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $f$
DECLARE n text:=private.pos_barcode_normalize(c); owner_id uuid;
BEGIN
 IF n IS NULL OR NOT private.pos_barcode_enabled(b) THEN RETURN; END IF;
 INSERT INTO private.pos_barcode_registry(branch_id,code,product_owner) VALUES(b,n,p) ON CONFLICT DO NOTHING;
 SELECT product_owner INTO owner_id FROM private.pos_barcode_registry WHERE branch_id=b AND code=n;
 IF owner_id IS DISTINCT FROM p THEN RAISE EXCEPTION 'BARCODE_CONFLICT' USING ERRCODE='23505'; END IF;
END $f$;
CREATE FUNCTION private.pos_barcode_guard_product() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF TG_OP='INSERT' AND private.pos_barcode_normalize(NEW.barcode) IS NULL AND private.pos_barcode_normalize(NEW.sku) IS NULL THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' AND (OLD.branch_id,OLD.barcode,OLD.sku) IS NOT DISTINCT FROM (NEW.branch_id,NEW.barcode,NEW.sku) THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' AND NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
  PERFORM private.pos_barcode_lock_branch(least(OLD.branch_id,NEW.branch_id));
  IF greatest(OLD.branch_id,NEW.branch_id) IS DISTINCT FROM least(OLD.branch_id,NEW.branch_id) THEN PERFORM private.pos_barcode_lock_branch(greatest(OLD.branch_id,NEW.branch_id));END IF;
  IF private.pos_barcode_enabled(OLD.branch_id) OR private.pos_barcode_enabled(NEW.branch_id) THEN RAISE EXCEPTION 'BARCODE_BRANCH_MOVE_REVIEW_REQUIRED' USING ERRCODE='55000';END IF;
 ELSE PERFORM private.pos_barcode_lock_branch(NEW.branch_id);END IF;
 PERFORM private.pos_barcode_reserve(NEW.branch_id,NEW.barcode,NEW.id);
 PERFORM private.pos_barcode_reserve(NEW.branch_id,NEW.sku,NEW.id);
 RETURN NEW;
END $f$;
CREATE TRIGGER pos_barcode_guard_product BEFORE INSERT OR UPDATE OF branch_id,barcode,sku ON public.products
FOR EACH ROW EXECUTE FUNCTION private.pos_barcode_guard_product();
CREATE FUNCTION private.pos_barcode_guard_unit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE b uuid;old_b uuid; rec record;
BEGIN
 IF TG_OP='INSERT' AND private.pos_barcode_normalize(NEW.barcode) IS NULL THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' AND ((OLD.product_id,OLD.barcode,OLD.is_base) IS NOT DISTINCT FROM (NEW.product_id,NEW.barcode,NEW.is_base) OR
    (private.pos_barcode_normalize(OLD.barcode) IS NULL AND private.pos_barcode_normalize(NEW.barcode) IS NULL)) THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' AND NEW.product_id IS DISTINCT FROM OLD.product_id THEN
  FOR rec IN SELECT id,branch_id FROM public.products WHERE id IN (OLD.product_id,NEW.product_id) ORDER BY id FOR NO KEY UPDATE LOOP
    IF rec.id=NEW.product_id THEN b:=rec.branch_id;ELSE old_b:=rec.branch_id;END IF;
  END LOOP;
  PERFORM private.pos_barcode_lock_branch(least(old_b,b));
  IF greatest(old_b,b) IS DISTINCT FROM least(old_b,b) THEN PERFORM private.pos_barcode_lock_branch(greatest(old_b,b));END IF;
  IF private.pos_barcode_enabled(old_b) OR private.pos_barcode_enabled(b) THEN RAISE EXCEPTION 'BARCODE_UNIT_MOVE_REVIEW_REQUIRED' USING ERRCODE='55000';END IF;
 ELSE
  SELECT branch_id INTO b FROM public.products WHERE id=NEW.product_id FOR NO KEY UPDATE;
  PERFORM private.pos_barcode_lock_branch(b);
 END IF;
 PERFORM private.pos_barcode_reserve(b,NEW.barcode,NEW.product_id);
 RETURN NEW;
END $f$;
CREATE TRIGGER pos_barcode_guard_unit BEFORE INSERT OR UPDATE OF product_id,barcode,is_base ON public.product_units
FOR EACH ROW EXECUTE FUNCTION private.pos_barcode_guard_unit();

-- Indexed target-product check only. This does not scan every branch on edits.
CREATE FUNCTION private.pos_barcode_assert_final(p uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $f$
DECLARE b uuid;product_barcode text;product_sku text;
BEGIN
 SELECT branch_id,private.pos_barcode_normalize(barcode),private.pos_barcode_normalize(sku)
  INTO b,product_barcode,product_sku FROM public.products WHERE id=p;
 IF b IS NULL OR NOT private.pos_barcode_enabled(b) THEN RETURN; END IF;
 IF EXISTS (
  SELECT 1 FROM public.product_units u WHERE u.product_id=p AND private.pos_barcode_normalize(u.barcode) IS NOT NULL
  GROUP BY private.pos_barcode_normalize(u.barcode)
  HAVING count(*)>1 OR (bool_or(NOT u.is_base) AND (private.pos_barcode_normalize(u.barcode)=product_barcode OR private.pos_barcode_normalize(u.barcode)=product_sku))
 ) THEN RAISE EXCEPTION 'BARCODE_CONFLICT' USING ERRCODE='23505'; END IF;
END $f$;
CREATE FUNCTION private.pos_barcode_final_product() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.barcode,OLD.sku,OLD.branch_id) IS NOT DISTINCT FROM (NEW.barcode,NEW.sku,NEW.branch_id) THEN RETURN NULL;END IF;
 PERFORM private.pos_barcode_assert_final(NEW.id);RETURN NULL;
END $f$;
CREATE FUNCTION private.pos_barcode_final_unit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.barcode,OLD.is_base,OLD.product_id) IS NOT DISTINCT FROM (NEW.barcode,NEW.is_base,NEW.product_id) THEN RETURN NULL;END IF;
 IF private.pos_barcode_normalize(NEW.barcode) IS NOT NULL THEN PERFORM private.pos_barcode_assert_final(NEW.product_id);END IF;
 RETURN NULL;
END $f$;
CREATE CONSTRAINT TRIGGER pos_barcode_final_product AFTER INSERT OR UPDATE ON public.products
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.pos_barcode_final_product();
CREATE CONSTRAINT TRIGGER pos_barcode_final_unit AFTER INSERT OR UPDATE ON public.product_units
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.pos_barcode_final_unit();

-- Audits all existing aliases (including archived products) only on explicit request.
CREATE FUNCTION private.pos_barcode_audit_branch(b uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $f$
 WITH codes AS (
  SELECT private.pos_barcode_normalize(x.code) code,p.id owner_id FROM public.products p CROSS JOIN LATERAL(VALUES(p.barcode),(p.sku)) x(code) WHERE p.branch_id=b
  UNION ALL SELECT private.pos_barcode_normalize(u.barcode),p.id FROM public.product_units u JOIN public.products p ON p.id=u.product_id WHERE p.branch_id=b
 ),cross_conflicts AS(SELECT code,count(DISTINCT owner_id) owners FROM codes WHERE code IS NOT NULL GROUP BY code HAVING count(DISTINCT owner_id)>1),
 reservation_conflicts AS(SELECT DISTINCT c.code FROM codes c JOIN private.pos_barcode_registry r ON r.branch_id=b AND r.code=c.code WHERE r.product_owner<>c.owner_id),
 unit_codes AS (
  SELECT u.product_id,private.pos_barcode_normalize(u.barcode) code,count(*) n,bool_or(NOT u.is_base) nonbase,
   private.pos_barcode_normalize(p.barcode) product_barcode,private.pos_barcode_normalize(p.sku) product_sku
  FROM public.product_units u JOIN public.products p ON p.id=u.product_id WHERE p.branch_id=b AND private.pos_barcode_normalize(u.barcode) IS NOT NULL
  GROUP BY u.product_id,private.pos_barcode_normalize(u.barcode),p.barcode,p.sku
 ),unit_conflicts AS(SELECT product_id,code,n FROM unit_codes WHERE n>1 OR (nonbase AND (code=product_barcode OR code=product_sku)))
 SELECT jsonb_build_object('conflicts',coalesce((SELECT jsonb_agg(to_jsonb(cross_conflicts) ORDER BY code) FROM cross_conflicts),'[]'::jsonb),
  'unit_conflicts',coalesce((SELECT jsonb_agg(to_jsonb(unit_conflicts) ORDER BY product_id,code) FROM unit_conflicts),'[]'::jsonb),
  'reservation_conflicts',coalesce((SELECT jsonb_agg(code ORDER BY code) FROM reservation_conflicts),'[]'::jsonb));
$f$;

-- Public wrappers expose only branch status/aggregate audit, never registry rows.
CREATE FUNCTION private.pos_barcode_control_authorized(b uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $f$
 SELECT auth.uid() IS NOT NULL
 AND EXISTS(SELECT FROM public.users u WHERE u.id=auth.uid() AND u.is_active AND u.role='super_admin')
 AND public.can_permission('settings.manage') IS TRUE AND public.user_may_access_branch(b) IS TRUE
 AND EXISTS(SELECT FROM public.branches x WHERE x.id=b AND x.is_active);
$f$;
CREATE FUNCTION private.pos_barcode_audit_counts(b uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $f$
 SELECT jsonb_build_object('cross_product_conflicts',jsonb_array_length(a->'conflicts'),
  'same_product_unit_conflicts',jsonb_array_length(a->'unit_conflicts'),
  'historical_reservation_conflicts',jsonb_array_length(a->'reservation_conflicts'))
 FROM (SELECT private.pos_barcode_audit_branch(b) a) q;
$f$;
CREATE FUNCTION private.get_pos_barcode_guard_state(p_branch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT FROM public.users WHERE id=auth.uid() AND is_active)
 OR public.can_permission('products.view') IS NOT TRUE OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
 OR NOT EXISTS(SELECT FROM public.branches WHERE id=p_branch_id AND is_active) THEN RAISE EXCEPTION 'BARCODE_GUARD_FORBIDDEN' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('branch_id',p_branch_id,'enabled',private.pos_barcode_enabled(p_branch_id));
END $f$;
CREATE FUNCTION private.audit_pos_barcode_guard(p_branch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF NOT private.pos_barcode_control_authorized(p_branch_id) THEN RAISE EXCEPTION 'BARCODE_GUARD_FORBIDDEN' USING ERRCODE='42501';END IF;
 RETURN private.pos_barcode_audit_counts(p_branch_id)||jsonb_build_object('branch_id',p_branch_id,'enabled',private.pos_barcode_enabled(p_branch_id));
END $f$;
CREATE FUNCTION private.enable_pos_barcode_guard(p_branch_id uuid,p_confirm_branch_id uuid,p_confirmation text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE audit jsonb;
BEGIN
 IF NOT private.pos_barcode_control_authorized(p_branch_id) THEN RAISE EXCEPTION 'BARCODE_GUARD_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF p_confirm_branch_id IS DISTINCT FROM p_branch_id OR p_confirmation IS DISTINCT FROM 'ENABLE_POS_BARCODE_GUARD'
 THEN RAISE EXCEPTION 'BARCODE_GUARD_CONFIRMATION_REQUIRED' USING ERRCODE='22023';END IF;
 PERFORM private.pos_barcode_lock_branch(p_branch_id);
 IF NOT private.pos_barcode_control_authorized(p_branch_id) THEN RAISE EXCEPTION 'BARCODE_GUARD_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF private.pos_barcode_enabled(p_branch_id) THEN RETURN jsonb_build_object('success',true,'branch_id',p_branch_id,'enabled',true,'already',true);END IF;
 audit:=private.pos_barcode_audit_counts(p_branch_id);
 IF (audit->>'cross_product_conflicts')::integer>0 OR (audit->>'same_product_unit_conflicts')::integer>0
 OR (audit->>'historical_reservation_conflicts')::integer>0 THEN RETURN audit||jsonb_build_object('success',false,'error','BARCODE_AUDIT_CONFLICT','branch_id',p_branch_id);END IF;
 INSERT INTO private.pos_barcode_registry(branch_id,code,product_owner)
 SELECT DISTINCT p_branch_id,x.code,x.p FROM (
  SELECT private.pos_barcode_normalize(c.code) code,p.id p FROM public.products p CROSS JOIN LATERAL(VALUES(p.barcode),(p.sku)) c(code) WHERE p.branch_id=p_branch_id
  UNION ALL SELECT private.pos_barcode_normalize(u.barcode),p.id FROM public.product_units u JOIN public.products p ON p.id=u.product_id WHERE p.branch_id=p_branch_id
 )x WHERE x.code IS NOT NULL ON CONFLICT DO NOTHING;
 INSERT INTO private.pos_barcode_branch_opt_in(branch_id,enabled,enabled_at,enabled_by,disabled_at)
 VALUES(p_branch_id,true,clock_timestamp(),auth.uid(),NULL)
 ON CONFLICT(branch_id) DO UPDATE SET enabled=true,enabled_at=excluded.enabled_at,enabled_by=excluded.enabled_by,disabled_at=NULL;
 RETURN audit||jsonb_build_object('success',true,'branch_id',p_branch_id,'enabled',true);
END $f$;
REVOKE ALL ON FUNCTION private.pos_barcode_normalize(text),private.pos_barcode_lock_branch(uuid),private.pos_barcode_enabled(uuid),
 private.pos_barcode_reserve(uuid,text,uuid),private.pos_barcode_guard_product(),private.pos_barcode_guard_unit(),
 private.pos_barcode_assert_final(uuid),private.pos_barcode_final_product(),private.pos_barcode_final_unit(),private.pos_barcode_audit_branch(uuid),
 private.pos_barcode_control_authorized(uuid),private.pos_barcode_audit_counts(uuid),private.get_pos_barcode_guard_state(uuid),
 private.audit_pos_barcode_guard(uuid),private.enable_pos_barcode_guard(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.get_pos_barcode_guard_state(uuid),private.audit_pos_barcode_guard(uuid),private.enable_pos_barcode_guard(uuid,uuid,text) TO authenticated;
CREATE FUNCTION public.get_pos_barcode_guard_state(p_branch_id uuid) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $f$
 SELECT private.get_pos_barcode_guard_state(p_branch_id);
$f$;
CREATE FUNCTION public.audit_pos_barcode_guard(p_branch_id uuid) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $f$
 SELECT private.audit_pos_barcode_guard(p_branch_id);
$f$;
CREATE FUNCTION public.enable_pos_barcode_guard(p_branch_id uuid,p_confirm_branch_id uuid,p_confirmation text) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $f$
 SELECT private.enable_pos_barcode_guard(p_branch_id,p_confirm_branch_id,p_confirmation);
$f$;
REVOKE ALL ON FUNCTION public.get_pos_barcode_guard_state(uuid),public.audit_pos_barcode_guard(uuid),public.enable_pos_barcode_guard(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_pos_barcode_guard_state(uuid),public.audit_pos_barcode_guard(uuid),public.enable_pos_barcode_guard(uuid,uuid,text) TO authenticated;
NOTIFY pgrst,'reload schema';
