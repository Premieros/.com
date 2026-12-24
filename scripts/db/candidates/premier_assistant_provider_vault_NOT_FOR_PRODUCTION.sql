-- Review candidate; isolated transactional integration only, no production application.
CREATE TABLE private.premier_assistant_provider_keys (
 id uuid PRIMARY KEY, provider text NOT NULL CHECK(provider IN ('openrouter','gemini','groq')),
 account_id text NOT NULL CHECK(char_length(account_id) BETWEEN 1 AND 100),
 label text NOT NULL CHECK(char_length(label) BETWEEN 1 AND 100),
 model text NOT NULL CHECK(char_length(model) BETWEEN 1 AND 160),
 priority integer NOT NULL CHECK(priority BETWEEN 1 AND 1000),
 envelope jsonb NOT NULL CHECK(jsonb_typeof(envelope)='object'),
 version integer NOT NULL CHECK(version>0),
 updated_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.premier_assistant_provider_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.premier_assistant_provider_keys FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;
-- No direct table grant. Only encrypted write through a normal authenticated super admin;
-- runtime reads, verified account identities and provider activation are intentionally absent.
CREATE FUNCTION public.premier_assistant_provider_manage(p_action text,p_args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); keyrecord private.premier_assistant_provider_keys%ROWTYPE; target uuid; expected int;
  data jsonb; enc jsonb; v_provider text; v_account text; v_label text; v_model text; v_priority int;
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
 IF p_action NOT IN ('save','remove') OR jsonb_typeof(p_args->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_args->'version') IS DISTINCT FROM 'number' OR (p_args->>'version')!~'^[0-9]{1,9}$' THEN
   RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
 END IF;
 target:=(p_args->>'id')::uuid; expected:=(p_args->>'version')::int;
 PERFORM pg_advisory_xact_lock(hashtextextended('premier-assistant-provider-vault',0));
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
 IF v_provider NOT IN ('openrouter','gemini','groq') OR char_length(v_account) NOT BETWEEN 1 AND 100 OR char_length(v_label) NOT BETWEEN 1 AND 100 OR
    v_model !~ '^[a-zA-Z0-9._:/-]{1,160}$' OR v_priority NOT BETWEEN 1 AND 1000 OR
    jsonb_typeof(enc) IS DISTINCT FROM 'object' OR enc-ARRAY['v','iv','ciphertext']<>'{}'::jsonb OR
    enc->'v' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(enc->'iv') IS DISTINCT FROM 'string' OR
    jsonb_typeof(enc->'ciphertext') IS DISTINCT FROM 'string' OR (enc->>'iv')!~'^[A-Za-z0-9+/]{16}$' OR
    char_length(enc->>'ciphertext') NOT BETWEEN 32 AND 704 OR (enc->>'ciphertext')!~'^[A-Za-z0-9+/]+={0,2} OR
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
REVOKE ALL ON FUNCTION public.premier_assistant_provider_manage(text,jsonb) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT EXECUTE ON FUNCTION public.premier_assistant_provider_manage(text,jsonb) TO authenticated;
 OR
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
REVOKE ALL ON FUNCTION public.premier_assistant_provider_manage(text,jsonb) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT EXECUTE ON FUNCTION public.premier_assistant_provider_manage(text,jsonb) TO authenticated;
