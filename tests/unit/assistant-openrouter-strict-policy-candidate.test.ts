import {describe,expect,it} from 'vitest';
import {reviewStrictCandidate} from '../../scripts/qa/openrouter-strict-policy-candidate';
function sample(){
  const now=1_800_000_000_000;
  const ep={model_id:'z-ai/glm-5.3:free',name:'Decart | z-ai/glm-5.3-20260816:free',tag:'decart/fp4',provider_name:'Decart',pricing:{prompt:'0',completion:'0',discount:0},status:0,service_tier:null,supports_implicit_caching:false};
  // Synthetic public-schema and key-metadata fixture only; no credentials/accounts.
  return {now,configuredModel:ep.model_id,keyMetadata:{observedAt:now,payload:{data:{limit:0,limit_remaining:0,is_free_tier:true,is_management_key:false,is_provisioning_key:false,byok_usage:0,free_model_daily_requests:{remaining:12},data_policy:{free_model_training_disabled:true,paid_model_training_disabled:true,zdr_required:{other:true}}}}},endpointMetadata:{observedAt:now,payload:{data:{id:ep.model_id,endpoints:[{...ep}]}}},zdrMetadata:{observedAt:now,payload:{data:[{...ep,safety_retention:false}]}}};
}
describe('strict free assistant policy candidate (not runtime)',()=>{
  it('never activates even on complete synthetic metadata and narrows prospective routing',()=>{
    const r=reviewStrictCandidate(sample());
    expect(r).toMatchObject({activationAllowed:false,metadataEligible:true,reason:'ACCOUNT_PRIVACY_UNVERIFIED',proposedRouting:{model:'z-ai/glm-5.3:free',provider:{only:['decart/fp4'],allow_fallbacks:false,service_tier:'default',zdr:true,data_collection:'deny',require_parameters:true,max_price:{prompt:0,completion:0,request:0,image:0}}}});
    if(r.metadataEligible)expect(r.outstanding).toContain('ACCOUNT_INPUT_OUTPUT_LOGGING_OFF');
  });
  it('rejects automatic model selection, paid alternatives, stale/future proof',()=>{
    for(const configuredModel of ['openrouter/free','z-ai/glm-5.3','z-ai/glm-5.4:free'])expect(reviewStrictCandidate({...sample(),configuredModel})).toMatchObject({activationAllowed:false,metadataEligible:false});
    for(const delta of [-300001,1]){const e=sample();e.endpointMetadata.observedAt=e.now+delta;expect(reviewStrictCandidate(e).reason).toBe('METADATA_STALE_OR_FUTURE');}
  });
  it('rejects absent or false training and account ZDR proof, no coercion',()=>{
    for(const bad of [undefined,null,false,'true']){
      const e=sample();expect(reviewStrictCandidate({...e,keyMetadata:{...e.keyMetadata,payload:{data:{...e.keyMetadata.payload.data,data_policy:{...e.keyMetadata.payload.data.data_policy,free_model_training_disabled:bad}}}}}).reason).toBe('TRAINING_OPT_OUT_UNVERIFIED');
    }
    const e=sample();e.keyMetadata.payload.data.data_policy.zdr_required.other=false;expect(reviewStrictCandidate(e).reason).toBe('ACCOUNT_ZDR_REQUIRED_UNVERIFIED');
  });
  it('requires zero budget, free account, limited quota and ordinary key role',()=>{
    const variations=[{limit:null},{limit:'0'},{limit_remaining:1},{is_free_tier:false},{is_management_key:true},{is_provisioning_key:true},{byok_usage:0.01},{free_model_daily_requests:{remaining:0}},{free_model_daily_requests:{remaining:'12'}}];
    for(const v of variations){const e=sample();expect(reviewStrictCandidate({...e,keyMetadata:{...e.keyMetadata,payload:{data:{...e.keyMetadata.payload.data,...v}}}})).toMatchObject({activationAllowed:false,metadataEligible:false});}
  });
  it('rejects changed provider identity, new endpoints, nonzero and unknown prices, implicit caching',()=>{
    const variations=[{tag:'decart/fp4/us'},{provider_name:'Other'},{model_id:'z-ai/glm-5.3'},{name:'Decart | changed'},{pricing:{prompt:'0.01',completion:'0'}},{pricing:{prompt:'0',completion:'0',request:'1'}},{pricing:{prompt:'0'}},{pricing:{prompt:null,completion:'0'}},{status:1},{service_tier:'priority'},{supports_implicit_caching:true}];
    for(const v of variations){const e=sample();expect(reviewStrictCandidate({...e,endpointMetadata:{...e.endpointMetadata,payload:{data:{...e.endpointMetadata.payload.data,endpoints:[{...e.endpointMetadata.payload.data.endpoints[0],...v}]}}}}).reason).toBe('ENDPOINT_OR_ZERO_PRICE_UNVERIFIED');}
    const e=sample();e.endpointMetadata.payload.data.endpoints.push({...e.endpointMetadata.payload.data.endpoints[0],tag:'decart/fp4/us'});expect(reviewStrictCandidate(e).reason).toBe('ENDPOINT_OR_ZERO_PRICE_UNVERIFIED');
  });
  it('strict ZDR is independently required, no safety retention or ambiguous row',()=>{
    for(const v of [true,null,undefined,'false']){const e=sample();expect(reviewStrictCandidate({...e,zdrMetadata:{...e.zdrMetadata,payload:{data:[{...e.zdrMetadata.payload.data[0],safety_retention:v}]}}}).reason).toBe('STRICT_ZDR_ENDPOINT_UNVERIFIED');}
    const e=sample();expect(reviewStrictCandidate({...e,zdrMetadata:{...e.zdrMetadata,payload:{data:[]}}}).reason).toBe('STRICT_ZDR_ENDPOINT_UNVERIFIED');
    e.zdrMetadata.payload.data.push({...e.zdrMetadata.payload.data[0]});expect(reviewStrictCandidate(e).reason).toBe('STRICT_ZDR_ENDPOINT_UNVERIFIED');
  });
});
