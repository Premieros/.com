-- CI-only metadata change candidate. No apply to production, no key retrieval or activation.
DO $guard$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.premier_assistant_provider_manage(text,jsonb)'::regprocedure)
     IS DISTINCT FROM '80e5de2b3336471a6e03bea1f05249b5' THEN
    RAISE EXCEPTION 'PREMIER_MODEL_METADATA_BASELINE_MISMATCH';
  END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.premier_assistant_provider_manage(p_action text,p_args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); keyrecord private.premier_assistant_provider_keys%ROWTYPE; target uuid; expected int;
  data jsonb; enc jsonb; v_provider text; v_account text; v_label text; v_model text; v_priority int; new_version int;
BEGIN
 IF actor IS NULL OR auth.jwt()->>'client_id' IS NOT NULL OR auth.jwt()->>'role' IS DISTINCT FROM 'authenticated' OR
    NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=NULLIF(auth.jwt()->>'session_id','')::uuid AND s.user_id=actor) OR
    NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=actor AND u.is_active AND u.role='super_admin') THEN
    RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED');
 END IF;
 IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR char_length(p_args::text)>2500 THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
 END IF;
 IF p_action='list' AND p_args='{}'::jsonb THEN
   SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.priority,x.id),'[]'::jsonb) INTO data FROM (
      SELECT id,provider,account_id,label,model,priority,version,updated_at FROM private.premier_assistant_provider_keys ORDER BY priority,id LIMIT 48
   ) x;
   RETURN jsonb_build_object('success',true,'rows',data);
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('save','remove','set_model') OR jsonb_typeof(p_args->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_args->'version') IS DISTINCT FROM 'number' OR (p_args->>'version')!~'^[0-9]{1,9}$' THEN
   RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
 END IF;
 target:=(p_args->>'id')::uuid; expected:=(p_args->>'version')::int;
 PERFORM pg_advisory_xact_lock(hashtextextended('premier-assistant-provider-vault',0));
 IF p_action='set_model' THEN
   IF expected<1 OR expected>=999999999 OR p_args-ARRAY['id','version','model']<>'{}'::jsonb OR jsonb_typeof(p_args->'model') IS DISTINCT FROM 'string' THEN
     RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
   END IF;
   v_model:=p_args->>'model';
   IF char_length(v_model)>160 OR (v_model<>'openrouter/free' AND v_model !~ '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+:free$') THEN
     RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('premier-assistant-quota:openrouter',0));
   UPDATE private.premier_assistant_provider_keys SET model=v_model,version=version+1,updated_by=actor,updated_at=now()
    WHERE id=target AND version=expected AND provider='openrouter' RETURNING version INTO new_version;
   IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','STALE_PROVIDER'); END IF;
   UPDATE private.premier_assistant_provider_activation SET enabled=false WHERE key_id=target;
   UPDATE private.premier_assistant_provider_probes SET finished_at=clock_timestamp(),passed=false WHERE key_id=target AND finished_at IS NULL;
   RETURN jsonb_build_object('success',true,'id',target,'version',new_version,'active',false);
 END IF;
 SELECT * INTO keyrecord FROM private.premier_assistant_provider_keys WHERE id=target FOR UPDATE;
 IF p_action='remove' THEN
   IF p_args-ARRAY['id','version']<>'{}'::jsonb OR keyrecord.id IS NULL OR expected<>keyrecord.version THEN
      RETURN jsonb_build_object('success',false,'error','STALE_PROVIDER');
   END IF;
   DELETE FROM private.premier_assistant_provider_keys WHERE id=target;
   RETURN jsonb_build_object('success',true,'id',target,'removed',true);
 END IF;
 IF p_args-ARRAY['id','version','provider','account_id','label','model','priority','envelope']<>'{}'::jsonb
    OR jsonb_typeof(p_args->'provider') IS DISTINCT FROM 'string' OR jsonb_typeof(p_args->'account_id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_args->'label') IS DISTINCT FROM 'string' OR jsonb_typeof(p_args->'model') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_args->'priority') IS DISTINCT FROM 'number' OR (p_args->>'priority')!~'^[0-9]{1,4}$' THEN
   RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
 END IF;
 v_provider:=p_args->>'provider'; v_account:=trim(p_args->>'account_id'); v_label:=trim(p_args->>'label'); v_model:=p_args->>'model'; v_priority:=(p_args->>'priority')::int;
 enc:=p_args->'envelope';
 IF v_provider NOT IN ('openrouter','gemini','groq','nvidia') OR char_length(v_account) NOT BETWEEN 1 AND 100 OR char_length(v_label) NOT BETWEEN 1 AND 100 OR
    v_model !~ '^[a-zA-Z0-9._:/-]{1,160}$' OR v_priority NOT BETWEEN 1 AND 1000 OR
    jsonb_typeof(enc) IS DISTINCT FROM 'object' OR enc-ARRAY['v','iv','ciphertext']<>'{}'::jsonb OR
    enc->'v' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(enc->'iv') IS DISTINCT FROM 'string' OR
    jsonb_typeof(enc->'ciphertext') IS DISTINCT FROM 'string' OR (enc->>'iv')!~'^[A-Za-z0-9+/]{16}$' OR
    char_length(enc->>'ciphertext') NOT BETWEEN 32 AND 704 OR (enc->>'ciphertext')!~'^[A-Za-z0-9+/]+={0,2}$' OR
    (v_provider='nvidia' AND v_model NOT IN ('nvidia/nemotron-3-ultra-550b-a55b','nvidia/nemotron-3.5-decision-8b')) OR
    (v_provider='openrouter' AND v_model<>'openrouter/free' AND v_model !~ '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+:free$') THEN
   RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
 END IF;
 IF keyrecord.id IS NULL THEN
   IF expected<>0 THEN RETURN jsonb_build_object('success',false,'error','STALE_PROVIDER'); END IF;
   IF (SELECT count(*) FROM private.premier_assistant_provider_keys)>=48 THEN RETURN jsonb_build_object('success',false,'error','PROVIDER_LIMIT'); END IF;
   INSERT INTO private.premier_assistant_provider_keys(id,provider,account_id,label,model,priority,envelope,version,updated_by)
   VALUES(target,v_provider,v_account,v_label,v_model,v_priority,enc,1,actor) RETURNING * INTO keyrecord;
 ELSE
   IF expected<>keyrecord.version OR v_provider<>keyrecord.provider OR v_account<>keyrecord.account_id THEN
     RETURN jsonb_build_object('success',false,'error','STALE_PROVIDER');
   END IF;
   UPDATE private.premier_assistant_provider_keys SET label=v_label,model=v_model,priority=v_priority,envelope=enc,version=version+1,updated_by=actor,updated_at=now() WHERE id=target RETURNING * INTO keyrecord;
 END IF;
 RETURN jsonb_build_object('success',true,'id',target,'version',keyrecord.version);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;
