-- Published public marketing content only; isolated from branch settings and business data.
-- The current static landing remains the fallback until a super admin publishes.
CREATE FUNCTION private.valid_company_landing_content(p_content jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text; v jsonb; s text; bytes bytea;
BEGIN
  IF p_content IS NULL OR jsonb_typeof(p_content)<>'object' OR octet_length(p_content::text)>1250000 THEN
    RETURN false;
  END IF;
  FOR k,v IN SELECT key,value FROM jsonb_each(p_content) LOOP
    IF jsonb_typeof(v)<>'string' THEN RETURN false; END IF;
    s := v#>>'{}';
    IF left(k,6)='image.' THEN
      IF substring(k FROM 7) NOT IN ('gallery.retail','gallery.restaurant','gallery.inventory','gallery.business','feature.point-of-sale','feature.restaurant-kitchen','feature.accounting','feature.inventory','feature.reports','feature.branches','feature.digital-orders','feature.integrations','about')
        OR length(s)>90000 OR s !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$' THEN RETURN false; END IF;
      BEGIN
        bytes := decode(substring(s FROM 24),'base64');
        IF octet_length(bytes)<5 OR substring(bytes FROM 1 FOR 3)<>decode('ffd8ff','hex')
          OR substring(bytes FROM octet_length(bytes)-1 FOR 2)<>decode('ffd9','hex') THEN RETURN false; END IF;
      EXCEPTION WHEN OTHERS THEN RETURN false;
      END;
    ELSE
      IF left(k,3) NOT IN ('ar.','en.') OR substring(k FROM 4) NOT IN (
        'hero.eyebrow','hero.line1','hero.line2','hero.copy',
        'gallery.retail','gallery.restaurant','gallery.inventory','gallery.business',
        'sectors.title','sectors.copy','sector.retail.title','sector.retail.detail',
        'sector.restaurants.title','sector.restaurants.detail','sector.factories.title','sector.factories.detail',
        'sector.digital.title','sector.digital.detail','features.title','features.copy',
        'feature.point-of-sale.title','feature.point-of-sale.detail','feature.restaurant-kitchen.title','feature.restaurant-kitchen.detail',
        'feature.accounting.title','feature.accounting.detail','feature.inventory.title','feature.inventory.detail',
        'feature.reports.title','feature.reports.detail','feature.branches.title','feature.branches.detail',
        'feature.digital-orders.title','feature.digital-orders.detail','feature.integrations.title','feature.integrations.detail',
        'features.imageNote','about.eyebrow','about.title','about.copy','footer.copy'
      ) OR length(s)>600 OR s !~ '[^[:space:]]' THEN RETURN false; END IF;
    END IF;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION private.valid_company_landing_content(jsonb) FROM PUBLIC, anon, authenticated;

CREATE TABLE public.company_landing_content (
  id integer PRIMARY KEY CHECK (id=1),
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  content jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (private.valid_company_landing_content(content))
);
ALTER TABLE public.company_landing_content ENABLE ROW LEVEL SECURITY;
INSERT INTO public.company_landing_content(id) VALUES (1);
REVOKE ALL ON public.company_landing_content FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_landing_content TO anon, authenticated;
-- No direct table writes: only the revision-checked publication function may update.
CREATE POLICY company_landing_published_read ON public.company_landing_content FOR SELECT TO anon, authenticated USING (id=1);
CREATE POLICY company_landing_superadmin_update ON public.company_landing_content FOR UPDATE TO authenticated
  USING (id=1 AND public.is_pos_admin()) WITH CHECK (id=1 AND public.is_pos_admin());

CREATE FUNCTION private.guard_company_landing_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.revision IS DISTINCT FROM OLD.revision+1 THEN
    RAISE EXCEPTION 'LANDING_CONFLICT';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_company_landing_revision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER company_landing_revision_guard BEFORE UPDATE ON public.company_landing_content
FOR EACH ROW EXECUTE FUNCTION private.guard_company_landing_revision();

-- Public read uses RLS. Publication is a narrow definer RPC, never a direct client UPDATE.
CREATE FUNCTION public.get_company_landing_content()
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('revision', revision, 'content', content)
  FROM public.company_landing_content WHERE id=1
$$;
CREATE FUNCTION private.publish_company_landing_content(p_content jsonb,p_revision integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_revision integer;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_pos_admin(),false) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF p_revision IS NULL OR p_revision<0 OR NOT private.valid_company_landing_content(p_content) THEN
    RAISE EXCEPTION 'INVALID_LANDING_CONTENT';
  END IF;
  UPDATE public.company_landing_content
  SET content=p_content,revision=revision+1
  WHERE id=1 AND revision=p_revision
  RETURNING revision INTO v_revision;
  IF v_revision IS NULL THEN RAISE EXCEPTION 'LANDING_CONFLICT'; END IF;
  RETURN v_revision;
END $$;
REVOKE ALL ON FUNCTION private.publish_company_landing_content(jsonb,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.publish_company_landing_content(jsonb,integer) TO authenticated;
CREATE FUNCTION public.publish_company_landing_content(p_content jsonb,p_revision integer)
RETURNS integer LANGUAGE sql SET search_path='' AS $$
  SELECT private.publish_company_landing_content(p_content,p_revision)
$$;
REVOKE ALL ON FUNCTION public.get_company_landing_content() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_company_landing_content(jsonb,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_company_landing_content() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_company_landing_content(jsonb,integer) TO authenticated;
