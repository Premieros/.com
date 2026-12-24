-- REVIEW CANDIDATE ONLY; no actual provider activation or configuration.
-- Depends on vault + web gateway candidates. Approval is tied to the exact key
-- revision, so replacing a key always invalidates its previous verification.
CREATE TABLE private.premier_assistant_provider_activation(
  key_id uuid PRIMARY KEY REFERENCES private.premier_assistant_provider_keys(id) ON DELETE CASCADE,
  verified_version int NOT NULL CHECK(verified_version>0), verified_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE private.premier_assistant_quota(
  provider text PRIMARY KEY CHECK(provider='openrouter'),
  quota_day date NOT NULL, attempts int NOT NULL CHECK(attempts>=0),
  last_attempt timestamptz NOT NULL, cooldown_until timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE TABLE private.premier_assistant_reservations(
  request_id uuid PRIMARY KEY, actor_id uuid NOT NULL, branch_id uuid NOT NULL,
  key_id uuid NOT NULL, quota_day date NOT NULL, created_at timestamptz NOT NULL
);
CREATE INDEX premier_assistant_reservations_actor_day ON private.premier_assistant_reservations(actor_id,quota_day);
CREATE INDEX premier_assistant_reservations_day ON private.premier_assistant_reservations(quota_day);
ALTER TABLE private.premier_assistant_provider_activation ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.premier_assistant_quota ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.premier_assistant_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.premier_assistant_provider_activation,private.premier_assistant_quota,private.premier_assistant_reservations
 FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;

-- Verified server proof + actual normal signed session + explicit tenant branch.
-- The initial runtime admits only request-level zero-price OpenRouter models,
-- with conservative provider-wide quotas independent of keys or labels.
CREATE FUNCTION public.premier_assistant_provider_runtime(p_proof text,p_branch_id uuid,p_action text,p_args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); rowdata private.premier_assistant_provider_keys%ROWTYPE;
  quota private.premier_assistant_quota%ROWTYPE; v_request_id uuid; target uuid; data jsonb;
  instant timestamptz:=clock_timestamp(); today date:=(clock_timestamp() AT TIME ZONE 'UTC')::date; until_time timestamptz;
BEGIN
 IF private.premier_assistant_runtime_allowed(p_proof) IS NOT TRUE THEN RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.branches b WHERE b.id=p_branch_id AND b.is_active)
    OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_ALLOWED'); END IF;
 IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR char_length(p_args::text)>1000 THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 IF p_action='routes' AND p_args='{}'::jsonb THEN
   SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.priority,x.id),'[]'::jsonb) INTO data FROM (
     SELECT k.id,k.provider,k.account_id,k.model,k.priority,true enabled
     FROM private.premier_assistant_provider_keys k JOIN private.premier_assistant_provider_activation a ON a.key_id=k.id AND a.enabled AND a.verified_version=k.version
     WHERE k.provider='openrouter' AND (k.model='openrouter/free' OR k.model~'^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+:free$') ORDER BY k.priority,k.id LIMIT 48
   ) x;
   SELECT * INTO quota FROM private.premier_assistant_quota WHERE provider='openrouter';
   RETURN jsonb_build_object('success',true,'branch_id',p_branch_id,'routes',data,
     'cooldown_until_ms',CASE WHEN quota.cooldown_until>instant THEN floor(extract(epoch FROM quota.cooldown_until)*1000)::bigint ELSE 0 END);
 END IF;
 IF p_action NOT IN ('claim','cooldown') OR jsonb_typeof(p_args->'request_id') IS DISTINCT FROM 'string' THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 v_request_id:=(p_args->>'request_id')::uuid;
 -- One quota lock per provider, not per key, branch or account label.
 PERFORM pg_advisory_xact_lock(hashtextextended('premier-assistant-quota:openrouter',0));
 IF p_action='cooldown' THEN
   IF p_args-ARRAY['request_id','until_ms']<>'{}'::jsonb OR jsonb_typeof(p_args->'until_ms') IS DISTINCT FROM 'number'
     OR NOT EXISTS(SELECT 1 FROM private.premier_assistant_reservations r WHERE r.request_id=v_request_id AND r.actor_id=actor AND r.branch_id=p_branch_id AND r.created_at>instant-interval '24 hours')
     THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
   until_time:=to_timestamp((p_args->>'until_ms')::double precision/1000);
   UPDATE private.premier_assistant_quota SET cooldown_until=greatest(cooldown_until,least(instant+interval '24 hours',greatest(instant+interval '1 minute',until_time))) WHERE provider='openrouter';
   RETURN jsonb_build_object('success',true);
 END IF;
 IF p_args-ARRAY['request_id','key_id']<>'{}'::jsonb OR jsonb_typeof(p_args->'key_id') IS DISTINCT FROM 'string' THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 target:=(p_args->>'key_id')::uuid;
 IF EXISTS(SELECT 1 FROM private.premier_assistant_reservations r WHERE r.request_id=v_request_id) THEN
   RETURN jsonb_build_object('success',false,'error','ALREADY_RESERVED');
 END IF;
 SELECT k.* INTO rowdata FROM private.premier_assistant_provider_keys k JOIN private.premier_assistant_provider_activation a ON a.key_id=k.id AND a.enabled AND a.verified_version=k.version
 WHERE k.id=target AND k.provider='openrouter' AND (k.model='openrouter/free' OR k.model~'^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+:free$') FOR SHARE OF k,a;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PROVIDER_NOT_VERIFIED'); END IF;
 SELECT * INTO quota FROM private.premier_assistant_quota WHERE provider='openrouter' FOR UPDATE;
 IF FOUND AND (quota.cooldown_until>instant OR (quota.quota_day=today AND quota.attempts>=40) OR quota.last_attempt>instant-interval '4 seconds') THEN
   RETURN jsonb_build_object('success',false,'error','QUOTA_EXHAUSTED');
 END IF;
 IF (SELECT count(*) FROM private.premier_assistant_reservations WHERE actor_id=actor AND quota_day=today)>=5 THEN
   RETURN jsonb_build_object('success',false,'error','USER_QUOTA_EXHAUSTED');
 END IF;
 DELETE FROM private.premier_assistant_reservations WHERE quota_day<today-7;
 INSERT INTO private.premier_assistant_quota(provider,quota_day,attempts,last_attempt) VALUES('openrouter',today,1,instant)
 ON CONFLICT(provider) DO UPDATE SET quota_day=excluded.quota_day,
  attempts=CASE WHEN premier_assistant_quota.quota_day=excluded.quota_day THEN premier_assistant_quota.attempts+1 ELSE 1 END,
  last_attempt=excluded.last_attempt;
 INSERT INTO private.premier_assistant_reservations(request_id,actor_id,branch_id,key_id,quota_day,created_at) VALUES(v_request_id,actor,p_branch_id,target,today,instant);
 RETURN jsonb_build_object('success',true,'branch_id',p_branch_id,'key_id',rowdata.id,'version',rowdata.version,'provider',rowdata.provider,'account_id',rowdata.account_id,'model',rowdata.model,'envelope',rowdata.envelope);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;
REVOKE ALL ON FUNCTION public.premier_assistant_provider_runtime(text,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT EXECUTE ON FUNCTION public.premier_assistant_provider_runtime(text,uuid,text,jsonb) TO authenticated;
