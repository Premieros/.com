-- Isolated review candidate: super-admin can verify an exact OpenRouter key revision
-- using a fixed synthetic request. Probes share the runtime's provider-wide budget.
CREATE TABLE private.premier_assistant_provider_probes(
  request_id uuid PRIMARY KEY, actor_id uuid NOT NULL, key_id uuid NOT NULL,
  key_version int NOT NULL, quota_day date NOT NULL, created_at timestamptz NOT NULL,
  finished_at timestamptz, passed boolean
);
ALTER TABLE private.premier_assistant_provider_probes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.premier_assistant_provider_probes FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;
CREATE INDEX premier_assistant_provider_probes_actor_day ON private.premier_assistant_provider_probes(actor_id,quota_day);

CREATE FUNCTION public.premier_assistant_provider_probe(p_proof text,p_action text,p_args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); target uuid; request_key uuid; expected int;
  rowdata private.premier_assistant_provider_keys%ROWTYPE;
  attempt private.premier_assistant_provider_probes%ROWTYPE;
  quota private.premier_assistant_quota%ROWTYPE; data jsonb;
  instant timestamptz:=clock_timestamp(); today date:=(clock_timestamp() AT TIME ZONE 'UTC')::date; until_time timestamptz;
BEGIN
 IF private.premier_assistant_runtime_allowed(p_proof) IS NOT TRUE OR
   NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=actor AND u.is_active AND u.role='super_admin')
 THEN RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED'); END IF;
 IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR char_length(p_args::text)>1000
 THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 IF p_action='states' AND p_args='{}'::jsonb THEN
   SELECT COALESCE(jsonb_agg(jsonb_build_object('id',k.id,'version',k.version,'active',COALESCE(a.enabled AND a.verified_version=k.version,false)) ORDER BY k.id),'[]'::jsonb)
     INTO data FROM private.premier_assistant_provider_keys k LEFT JOIN private.premier_assistant_provider_activation a ON a.key_id=k.id;
   RETURN jsonb_build_object('success',true,'states',data);
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('start','finish','deactivate') OR jsonb_typeof(p_args->'key_id') IS DISTINCT FROM 'string' OR
    jsonb_typeof(p_args->'version') IS DISTINCT FROM 'number' THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 target:=(p_args->>'key_id')::uuid;expected:=(p_args->>'version')::int;
 PERFORM pg_advisory_xact_lock(hashtextextended('premier-assistant-quota:openrouter',0));
 SELECT k.* INTO rowdata FROM private.premier_assistant_provider_keys k WHERE k.id=target AND k.version=expected FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','STALE_PROVIDER'); END IF;
 IF p_action='deactivate' THEN
   IF p_args-ARRAY['key_id','version']<>'{}'::jsonb THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
   UPDATE private.premier_assistant_provider_activation SET enabled=false WHERE key_id=target;
   UPDATE private.premier_assistant_provider_probes SET finished_at=instant,passed=false WHERE key_id=target AND finished_at IS NULL;
   RETURN jsonb_build_object('success',true,'id',target,'version',expected,'active',false);
 END IF;
 IF rowdata.provider<>'openrouter' OR (rowdata.model<>'openrouter/free' AND rowdata.model!~'^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+:free$')
 THEN RETURN jsonb_build_object('success',false,'error','PROVIDER_REQUIRES_BILLING_PROOF'); END IF;
 IF jsonb_typeof(p_args->'request_id') IS DISTINCT FROM 'string' THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 request_key:=(p_args->>'request_id')::uuid;
 IF p_action='finish' THEN
   IF p_args-ARRAY['key_id','version','request_id','passed','cooldown_until_ms']<>'{}'::jsonb OR jsonb_typeof(p_args->'passed') IS DISTINCT FROM 'boolean' OR (p_args ? 'cooldown_until_ms' AND jsonb_typeof(p_args->'cooldown_until_ms') IS DISTINCT FROM 'number')
   THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
   SELECT * INTO attempt FROM private.premier_assistant_provider_probes WHERE request_id=request_key AND actor_id=actor AND key_id=target AND key_version=expected FOR UPDATE;
   IF NOT FOUND OR attempt.finished_at IS NOT NULL OR attempt.created_at<instant-interval '2 minutes' THEN RETURN jsonb_build_object('success',false,'error','PROBE_NOT_PENDING'); END IF;
   UPDATE private.premier_assistant_provider_probes SET finished_at=instant,passed=(p_args->>'passed')::boolean WHERE request_id=request_key;
   IF p_args ? 'cooldown_until_ms' THEN
     until_time:=to_timestamp((p_args->>'cooldown_until_ms')::double precision/1000);
     UPDATE private.premier_assistant_quota SET cooldown_until=greatest(cooldown_until,least(instant+interval '24 hours',greatest(instant+interval '1 minute',until_time))) WHERE provider='openrouter';
   END IF;
   IF (p_args->>'passed')::boolean THEN
     INSERT INTO private.premier_assistant_provider_activation(key_id,verified_version,verified_at,enabled) VALUES(target,expected,instant,true)
     ON CONFLICT(key_id) DO UPDATE SET verified_version=excluded.verified_version,verified_at=excluded.verified_at,enabled=true;
     RETURN jsonb_build_object('success',true,'id',target,'version',expected,'active',true);
   END IF;
   UPDATE private.premier_assistant_provider_activation SET enabled=false WHERE key_id=target AND verified_version=expected;
   RETURN jsonb_build_object('success',true,'id',target,'version',expected,'active',false);
 END IF;
 IF p_args-ARRAY['key_id','version','request_id']<>'{}'::jsonb THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS'); END IF;
 IF EXISTS(SELECT 1 FROM private.premier_assistant_provider_probes WHERE request_id=request_key) THEN RETURN jsonb_build_object('success',false,'error','ALREADY_RESERVED'); END IF;
 SELECT * INTO quota FROM private.premier_assistant_quota WHERE provider='openrouter' FOR UPDATE;
 IF FOUND AND (quota.cooldown_until>instant OR (quota.quota_day=today AND quota.attempts>=40) OR quota.last_attempt>instant-interval '4 seconds')
 THEN RETURN jsonb_build_object('success',false,'error','QUOTA_EXHAUSTED'); END IF;
 IF (SELECT count(*) FROM private.premier_assistant_provider_probes WHERE actor_id=actor AND quota_day=today)>=3
 THEN RETURN jsonb_build_object('success',false,'error','QUOTA_EXHAUSTED'); END IF;
 -- Only the shared provider quota is incremented; no quota multiplication by key.
 DELETE FROM private.premier_assistant_provider_probes WHERE quota_day<today-7;
 INSERT INTO private.premier_assistant_quota(provider,quota_day,attempts,last_attempt) VALUES('openrouter',today,1,instant)
 ON CONFLICT(provider) DO UPDATE SET quota_day=excluded.quota_day,
 attempts=CASE WHEN premier_assistant_quota.quota_day=excluded.quota_day THEN premier_assistant_quota.attempts+1 ELSE 1 END,last_attempt=excluded.last_attempt;
 INSERT INTO private.premier_assistant_provider_probes(request_id,actor_id,key_id,key_version,quota_day,created_at) VALUES(request_key,actor,target,expected,today,instant);
 RETURN jsonb_build_object('success',true,'id',target,'version',expected,'provider',rowdata.provider,'model',rowdata.model,'account_id',rowdata.account_id,'envelope',rowdata.envelope);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow THEN RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;
REVOKE ALL ON FUNCTION public.premier_assistant_provider_probe(text,text,jsonb) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT EXECUTE ON FUNCTION public.premier_assistant_provider_probe(text,text,jsonb) TO authenticated;
