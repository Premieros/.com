// QA-only metadata contract. Deliberately not imported by functions or UI.
// Never accepts a key, prompt, account attestation, or executable network dependency.
const MODEL='z-ai/glm-5.3:free';
const TAG='decart/fp4';
const NAME='Decart | z-ai/glm-5.3-20260816:free';
const REVIEW_WINDOW_MS=300000;
type Obj=Record<string,unknown>;
const object=(v:unknown):Obj|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Obj:null;
const zero=(v:unknown)=>v===0||v==='0';
const positiveInteger=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const isFresh=(at:number,now:number)=>Number.isSafeInteger(at)&&Number.isSafeInteger(now)&&at<=now&&now-at<=REVIEW_WINDOW_MS;
const blocked=(reason:string)=>({activationAllowed:false as const,metadataEligible:false as const,reason});
function zeroPrice(value:unknown){
  const p=object(value);
  return !!p&&zero(p.prompt)&&zero(p.completion)&&Object.values(p).every(zero);
}
function exactEndpoint(value:unknown){
  const e=object(value);
  return !!e&&e.model_id===MODEL&&e.tag===TAG&&e.provider_name==='Decart'&&e.name===NAME
    &&zeroPrice(e.pricing)&&e.status===0&&e.service_tier===null&&e.supports_implicit_caching===false;
}
type Sample={observedAt:number;payload:unknown};
type Evidence={now:number;configuredModel:unknown;keyMetadata:Sample;endpointMetadata:Sample;zdrMetadata:Sample};
export function reviewStrictCandidate(e:Evidence){
  if(e.configuredModel!==MODEL)return blocked('MODEL_NOT_EXACT');
  if(![e.keyMetadata,e.endpointMetadata,e.zdrMetadata].every(x=>isFresh(x.observedAt,e.now)))return blocked('METADATA_STALE_OR_FUTURE');
  const k=object(object(e.keyMetadata.payload)?.data);
  if(!k||k.limit!==0||k.limit_remaining!==0||k.is_free_tier!==true)return blocked('ZERO_BUDGET_UNVERIFIED');
  if(k.is_management_key!==false||k.is_provisioning_key!==false)return blocked('KEY_ROLE_UNVERIFIED');
  if(k.byok_usage!==0)return blocked('BYOK_USAGE_UNVERIFIED');
  if(!positiveInteger(object(k.free_model_daily_requests)?.remaining))return blocked('FREE_QUOTA_UNVERIFIED_OR_EMPTY');
  const policy=object(k.data_policy);
  if(policy?.free_model_training_disabled!==true||policy.paid_model_training_disabled!==true)return blocked('TRAINING_OPT_OUT_UNVERIFIED');
  if(object(policy.zdr_required)?.other!==true)return blocked('ACCOUNT_ZDR_REQUIRED_UNVERIFIED');
  const model=object(object(e.endpointMetadata.payload)?.data);
  // The tag is a routing prefix, not a permanent triple. Reject any extra endpoint
  // rather than assuming that a new region/tier under the same prefix is equivalent.
  if(model?.id!==MODEL||!Array.isArray(model.endpoints)||model.endpoints.length!==1||!exactEndpoint(model.endpoints[0]))return blocked('ENDPOINT_OR_ZERO_PRICE_UNVERIFIED');
  const zr=object(e.zdrMetadata.payload)?.data;
  if(!Array.isArray(zr))return blocked('STRICT_ZDR_ENDPOINT_UNVERIFIED');
  const matches=zr.filter(x=>object(x)?.model_id===MODEL&&object(x)?.tag===TAG);
  if(matches.length!==1||!exactEndpoint(matches[0])||object(matches[0])?.safety_retention!==false)return blocked('STRICT_ZDR_ENDPOINT_UNVERIFIED');
  return {
    activationAllowed:false as const,metadataEligible:true as const,reason:'ACCOUNT_PRIVACY_UNVERIFIED',
    // This is a review artifact, not an authorization or a dispatchable request.
    // "only" plus fallback off narrows routing; it cannot prove account privacy.
    proposedRouting:{model:MODEL,provider:{only:[TAG],allow_fallbacks:false,service_tier:'default',zdr:true,data_collection:'deny',require_parameters:true,max_price:{prompt:0,completion:0,request:0,image:0}}},
    outstanding:['ACCOUNT_STRICT_ZDR_ONLY','ACCOUNT_INPUT_OUTPUT_LOGGING_OFF','ACCOUNT_PROVIDER_DATA_USE_OFF','ACCOUNT_NO_BYOK_CONFIGURATION','VERIFIED_POLICY_AND_COMPLIANCE_REVIEW','CURRENT_MAIN_INTEGRATION_AND_NATIVE_QA'],
  };
}
