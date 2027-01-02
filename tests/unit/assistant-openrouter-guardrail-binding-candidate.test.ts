import {createHash} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {reviewSyntheticGuardrailBinding as review} from '../../scripts/qa/openrouter-guardrail-binding-candidate';

// Tokens here are synthetic strings, never provider-format credentials.
const digest=(v:string)=>createHash('sha256').update(v,'utf8').digest('hex');
const key=digest('synthetic fixture A');
const otherKey=digest('synthetic fixture B');
const workspace='11111111-1111-4111-8111-111111111111';
const guardrail='22222222-2222-4222-8222-222222222222';
const otherWorkspace='33333333-3333-4333-8333-333333333333';
const otherGuardrail='44444444-4444-4444-8444-444444444444';
const now=1_800_000_000_000;

function sample(){
  return {now,runtimeKeyHash:key,expectedWorkspaceId:workspace,expectedGuardrailId:guardrail,
    managementKeyMetadata:{observedAt:now,payload:{data:{hash:key,workspace_id:workspace,disabled:false,expires_at:'2028-01-01T00:00:00Z',limit:0,limit_remaining:0,byok_usage:0,label:'Same display label'}}},
    guardrailMetadata:{observedAt:now,payload:{data:{id:guardrail,workspace_id:workspace,enforce_zdr_other:true,allow_safety_retention_other:false,enable_free_model_training:false,enable_paid_model_training:false,enable_free_model_publication:false,allow_provisional_providers:false}}},
    assignmentsMetadata:{observedAt:now,payload:{total_count:1,data:[{guardrail_id:guardrail,key_hash:key,key_label:'Same display label'}]}},
    currentKeyMetadata:{observedAt:now,payload:{data:{limit:0,limit_remaining:0,is_free_tier:true,is_management_key:false,is_provisioning_key:false,byok_usage:0,free_model_daily_requests:{remaining:10},data_policy:{free_model_training_disabled:true,paid_model_training_disabled:true,zdr_required:{other:true}}}}}
  };
}
function refuse(e:Parameters<typeof review>[0],reason:string){expect(review(e)).toEqual({activationAllowed:false,bindingShapeEligible:false,reason});}
describe('QA-only OpenRouter key guardrail metadata binding',()=>{
  it('validates synthetic matching hash, scope, direct policy, zero budget and fresh complete assignment, never activates or echoes identity',()=>{
    const result=review(sample());expect(result).toMatchObject({activationAllowed:false,bindingShapeEligible:true,reason:'SYNTHETIC_SHAPE_ONLY'});
    expect(JSON.stringify(result)).not.toContain(key);
    expect(JSON.stringify(result)).not.toContain(workspace);
    expect(JSON.stringify(result)).not.toContain(guardrail);
    if(result.bindingShapeEligible)expect(result.outstanding).toContain('POLICY_DISPATCH_RACE_AND_INTEGRATION');
  });
  it('rejects changed actual digest and same-label replacement, even with an otherwise valid tuple',()=>{
    refuse({...sample(),runtimeKeyHash:otherKey},'KEY_IDENTITY_UNVERIFIED');
    const e=sample();e.runtimeKeyHash=otherKey;e.managementKeyMetadata.payload.data.hash=otherKey;
    refuse(e,'DIRECT_KEY_ASSIGNMENT_UNVERIFIED');
    refuse({...sample(),runtimeKeyHash:key.toUpperCase()},'IDENTITY_SHAPE_UNVERIFIED');
  });
  it('requires exact scope and guardrail even when other metadata is good',()=>{
    const e=sample();e.managementKeyMetadata.payload.data.workspace_id=otherWorkspace;
    refuse(e,'KEY_IDENTITY_UNVERIFIED');
    const e2=sample();e2.guardrailMetadata.payload.data.workspace_id=otherWorkspace;
    refuse(e2,'GUARDRAIL_SCOPE_UNVERIFIED');
    const e3=sample();e3.guardrailMetadata.payload.data.id=otherGuardrail;
    refuse(e3,'GUARDRAIL_SCOPE_UNVERIFIED');
    const e4=sample();e4.assignmentsMetadata.payload.data[0].guardrail_id=otherGuardrail;
    refuse(e4,'DIRECT_KEY_ASSIGNMENT_UNVERIFIED');
  });
  it('refuses any stale, missing timestamp or future evidence independently',()=>{
    for(const field of ['managementKeyMetadata','guardrailMetadata','assignmentsMetadata','currentKeyMetadata'] as const){
      for(const observedAt of [now-300001,now+1,NaN]){
        const e=sample();e[field].observedAt=observedAt;refuse(e,'EVIDENCE_STALE_OR_FUTURE');
      }
    }
  });
  it('rejects incomplete, absent, inconsistent and duplicate assignment results',()=>{
    for(const total_count of [0,2,NaN]){
      const e=sample();e.assignmentsMetadata.payload.total_count=total_count;refuse(e,'ASSIGNMENT_INCOMPLETE_OR_AMBIGUOUS');
    }
    const e=sample();e.assignmentsMetadata.payload.data=[];
    refuse(e,'ASSIGNMENT_INCOMPLETE_OR_AMBIGUOUS');
    const e2=sample();e2.assignmentsMetadata.payload.data.push({...e2.assignmentsMetadata.payload.data[0]});
    refuse(e2,'ASSIGNMENT_INCOMPLETE_OR_AMBIGUOUS');
    const e3=sample();e3.assignmentsMetadata.payload.data[0].key_hash=otherKey;
    refuse(e3,'DIRECT_KEY_ASSIGNMENT_UNVERIFIED');
  });
  it('cannot substitute effective/global ZDR for explicit direct key retention and training policy',()=>{
    // Effective current-key metadata remains ZDR true in every case.
    for(const field of ['enforce_zdr_other','allow_safety_retention_other','enable_free_model_training','enable_paid_model_training','enable_free_model_publication','allow_provisional_providers'] as const){
      for(const v of [null,undefined,field==='enforce_zdr_other'?false:true,'false']){
        const e=sample(); e.guardrailMetadata.payload.data={...e.guardrailMetadata.payload.data,[field]:v} as typeof e.guardrailMetadata.payload.data;
        refuse(e,'DIRECT_POLICY_UNVERIFIED');
      }
    }
  });
  it('rejects disabled, expired, nonzero, unbounded and inconsistent management key information',()=>{
    for(const patch of [{disabled:true},{expires_at:'2025-01-01T00:00:00Z'},{expires_at:'not-date'},{expires_at:undefined},{limit:null},{limit:1},{limit_remaining:1},{byok_usage:1}]){
      const e=sample();e.managementKeyMetadata.payload.data={...e.managementKeyMetadata.payload.data,...patch} as typeof e.managementKeyMetadata.payload.data;
      refuse(e,'KEY_BUDGET_OR_STATUS_UNVERIFIED');
    }
  });
  it('rejects ordinary-key metadata inconsistent with direct management guardrail evidence',()=>{
    for(const patch of [{limit:1},{is_management_key:true},{is_provisioning_key:true},{is_free_tier:false},{free_model_daily_requests:{remaining:0}},{byok_usage:1},{data_policy:{free_model_training_disabled:true,paid_model_training_disabled:true,zdr_required:{other:false}}}]){
      const e=sample();e.currentKeyMetadata.payload.data={...e.currentKeyMetadata.payload.data,...patch};
      refuse(e,'CURRENT_KEY_POLICY_UNVERIFIED');
    }
  });
});
