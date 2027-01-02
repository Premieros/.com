// Synthetic, QA-only wire-shape validator. Must never be imported by runtime.
// No raw keys, network, prompts, account access, or settings writes. A supplied
// hash is merely fixture input, not authoritative runtime evidence.
type Sample={observedAt:number;payload:unknown};
type Evidence={
  now:number;
  // Synthetic SHA-256 digest of the exact hypothetical inference key.
  runtimeKeyHash:unknown;
  expectedWorkspaceId:unknown;
  expectedGuardrailId:unknown;
  managementKeyMetadata:Sample; // GET /keys/{hash}
  guardrailMetadata:Sample; // GET /guardrails/{id}
  assignmentsMetadata:Sample; // complete single-page GET /guardrails/{id}/assignments/keys
  currentKeyMetadata:Sample; // GET /key using the hypothetical inference key
};
type Obj=Record<string,unknown>;
const obj=(v:unknown):Obj|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Obj:null;
const data=(s:Sample)=>obj(obj(s.payload)?.data);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const fresh=(at:number,now:number)=>Number.isSafeInteger(at)&&Number.isSafeInteger(now)&&at>=0&&now>=at&&now-at<=300000;
const no=(reason:string)=>({activationAllowed:false as const,bindingShapeEligible:false as const,reason});
const expiresLater=(v:unknown,now:number)=>v===null||(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(v)&&Date.parse(v)>now);

export function reviewSyntheticGuardrailBinding(e:Evidence){
  if(!hash(e.runtimeKeyHash)||!uuid(e.expectedWorkspaceId)||!uuid(e.expectedGuardrailId))return no('IDENTITY_SHAPE_UNVERIFIED');
  if(![e.managementKeyMetadata,e.guardrailMetadata,e.assignmentsMetadata,e.currentKeyMetadata].every(s=>fresh(s.observedAt,e.now)))return no('EVIDENCE_STALE_OR_FUTURE');
  const k=data(e.managementKeyMetadata);
  if(k?.hash!==e.runtimeKeyHash||k.workspace_id!==e.expectedWorkspaceId)return no('KEY_IDENTITY_UNVERIFIED');
  if(k.disabled!==false||!expiresLater(k.expires_at,e.now)||k.limit!==0||k.limit_remaining!==0||k.byok_usage!==0)return no('KEY_BUDGET_OR_STATUS_UNVERIFIED');
  const g=data(e.guardrailMetadata);
  if(g?.id!==e.expectedGuardrailId||g.workspace_id!==e.expectedWorkspaceId)return no('GUARDRAIL_SCOPE_UNVERIFIED');
  // Only direct, unambiguous dedicated assignment in this candidate: any
  // extra or incomplete page requires another review, not permissive inference.
  const a=obj(e.assignmentsMetadata.payload);
  if(a?.total_count!==1||!Array.isArray(a.data)||a.data.length!==1)return no('ASSIGNMENT_INCOMPLETE_OR_AMBIGUOUS');
  const row=obj(a.data[0]);
  if(row?.guardrail_id!==e.expectedGuardrailId||row.key_hash!==e.runtimeKeyHash)return no('DIRECT_KEY_ASSIGNMENT_UNVERIFIED');
  // Explicit fields are required. Global ZDR or inherited legacy flags do not
  // prove this specific guardrail's strict safety-retention exclusions.
  if(g.enforce_zdr_other!==true||g.allow_safety_retention_other!==false||
     g.enable_free_model_training!==false||g.enable_paid_model_training!==false||
     g.enable_free_model_publication!==false||g.allow_provisional_providers!==false)return no('DIRECT_POLICY_UNVERIFIED');
  const c=data(e.currentKeyMetadata);
  const p=obj(c?.data_policy);
  const quota=obj(c?.free_model_daily_requests)?.remaining;
  if(c?.limit!==0||c.limit_remaining!==0||c.is_free_tier!==true||
     c.is_management_key!==false||c.is_provisioning_key!==false||c.byok_usage!==0||
     typeof quota!=='number'||!Number.isSafeInteger(quota)||quota<=0||
     p?.free_model_training_disabled!==true||p.paid_model_training_disabled!==true||
     obj(p.zdr_required)?.other!==true)return no('CURRENT_KEY_POLICY_UNVERIFIED');
  return {activationAllowed:false as const,bindingShapeEligible:true as const,reason:'SYNTHETIC_SHAPE_ONLY',
    outstanding:['AUTHENTICATED_RUNTIME_KEY_PROVENANCE','WORKSPACE_LOGGING_DISCOUNT_BROADCAST_SHADOW_AND_BYOK','EXACT_ENDPOINT_AND_INDEPENDENT_COMPLIANCE','POLICY_DISPATCH_RACE_AND_INTEGRATION']};
}
