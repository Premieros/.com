-- Preserve historical complaints and the existing recovery-code protocol.
ALTER TABLE qr_private.customer_support_threads
  ADD COLUMN customer_name text,
  ADD COLUMN customer_phone text,
  ADD CONSTRAINT customer_support_contact_pair CHECK (
    (customer_name IS NULL AND customer_phone IS NULL)
    OR (customer_name IS NOT NULL AND customer_phone IS NOT NULL
      AND char_length(customer_name) BETWEEN 2 AND 100
      AND customer_phone ~ '^\+?[0-9]{7,15}$')
  );

-- The private legacy start already validates active branch, body, kind, code,
-- rate limits and atomic first-message creation. Reuse it, adding immutable
-- metadata in the same transaction; an old code cannot acquire new identity.
CREATE FUNCTION qr_private.customer_support_start_with_contact(
  p_branch uuid,p_kind text,p_body text,p_code text,p_name text,p_phone text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_name text := trim(p_name);
  v_phone text := regexp_replace(translate(trim(p_phone),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),'[ ()-]','','g');
  v_hash text;
  v_existing qr_private.customer_support_threads%ROWTYPE;
  v_code text;
BEGIN
  IF p_code IS NULL OR p_code !~ '^[0-9a-f]{32}$' OR
    coalesce(char_length(v_name),0) NOT BETWEEN 2 AND 100 OR v_name ~ '[[:cntrl:]]' OR
    v_phone IS NULL OR v_phone !~ '^\+?[0-9]{7,15}$' THEN
    RAISE EXCEPTION 'INVALID_SUPPORT_CONTACT';
  END IF;
  v_hash := encode(sha256(convert_to(p_code,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended('customer-support:'||p_branch::text,0));
  SELECT * INTO v_existing FROM qr_private.customer_support_threads
    WHERE branch_id=p_branch AND code_hash=v_hash;
  IF FOUND AND (v_existing.customer_name IS DISTINCT FROM v_name OR
    v_existing.customer_phone IS DISTINCT FROM v_phone OR
    v_existing.kind IS DISTINCT FROM p_kind) THEN
    RAISE EXCEPTION 'SUPPORT_CONTACT_CHANGED';
  END IF;
  v_code := qr_private.customer_support_start(p_branch,p_kind,p_body,p_code);
  IF v_existing.id IS NULL THEN
    UPDATE qr_private.customer_support_threads
      SET customer_name=v_name,customer_phone=v_phone
      WHERE branch_id=p_branch AND code_hash=v_hash;
    IF NOT FOUND THEN RAISE EXCEPTION 'SUPPORT_CONTACT_NOT_SAVED'; END IF;
  END IF;
  RETURN v_code;
END;
$$;

CREATE FUNCTION public.customer_support_start_with_contact(
  p_branch uuid,p_kind text,p_body text,p_code text,p_name text,p_phone text
) RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT qr_private.customer_support_start_with_contact(p_branch,p_kind,p_body,p_code,p_name,p_phone)
$$;

-- Contact data is returned only by the existing permission-first staff guard.
-- Public recovery reads keep their existing message-only projection.
CREATE FUNCTION qr_private.customer_support_staff_list_with_contact(p_branch uuid,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM qr_private.require_staff(p_branch,'customers.manage');
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.created_at DESC,rows.id DESC) FROM (
    SELECT t.id,t.kind,t.created_at,t.customer_name,t.customer_phone,m.body AS latest_message,m.from_staff AS answered
    FROM qr_private.customer_support_threads t
    CROSS JOIN LATERAL (SELECT body,from_staff FROM qr_private.customer_support_messages WHERE thread_id=t.id ORDER BY created_at DESC,id DESC LIMIT 1) m
    WHERE t.branch_id=p_branch AND (p_before IS NULL OR (t.created_at,t.id) <
      (SELECT old.created_at,old.id FROM qr_private.customer_support_threads old WHERE old.branch_id=p_branch AND old.id=p_before))
    ORDER BY t.created_at DESC,t.id DESC LIMIT 30
  ) rows),'[]'::jsonb);
END;
$$;

CREATE FUNCTION public.customer_support_staff_list_with_contact(p_branch uuid,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT qr_private.customer_support_staff_list_with_contact(p_branch,p_before)
$$;

REVOKE ALL ON FUNCTION qr_private.customer_support_start_with_contact(uuid,text,text,text,text,text),
  public.customer_support_start_with_contact(uuid,text,text,text,text,text),
  qr_private.customer_support_staff_list_with_contact(uuid,uuid),
  public.customer_support_staff_list_with_contact(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION qr_private.customer_support_start_with_contact(uuid,text,text,text,text,text),
  public.customer_support_start_with_contact(uuid,text,text,text,text,text) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION qr_private.customer_support_staff_list_with_contact(uuid,uuid),
  public.customer_support_staff_list_with_contact(uuid,uuid) TO authenticated;

-- The public invoker's existing private follow implementation was not
-- executable by its intended callers. Restore only code-scoped follow.
GRANT EXECUTE ON FUNCTION qr_private.customer_support_follow(uuid,text,text) TO anon,authenticated;
