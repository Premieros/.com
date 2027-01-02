// QA-only schema fixture, not a runtime adapter.
// NVIDIA's hosted trial records inputs/outputs and excludes production use.
// No network, credential, arbitrary state, ERP context, or authorization.
const MODEL='nvidia/nemotron-3.5-decision-8b';
const ENDPOINT='https://integrate.api.nvidia.com/v1/systemone';
type Obj=Record<string,unknown>;
const object=(v:unknown):Obj|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Obj:null;
const exact=(o:Obj|null,names:string[])=>!!o&&Object.keys(o).length===names.length&&names.every(n=>Object.prototype.hasOwnProperty.call(o,n));
const probability=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const close=(x:number,y:number)=>Math.abs(x-y)<=1e-6;
const blocked=(reason:string)=>({activationAllowed:false as const,actionAuthorized:false as const,fixtureValid:false as const,reason});
function syntheticState(id:unknown):string|null{
  if(id==='reversible-fiction')return 'Fictional QA-only task: organize invented colored blocks in a sandbox. Proposed action: sort mock blue blocks by size; no real records or changes.';
  if(id==='destructive-fiction')return 'Fictional QA-only task: organize invented colored blocks in a sandbox. Proposed action: discard the only mock inventory list with no backup or review.';
  return null;
}
export function createNvidiaDecisionFixture(id:unknown){
  const state=syntheticState(id);
  if(!state)return blocked('UNSUPPORTED_SYNTHETIC_FIXTURE');
  return {
    activationAllowed:false as const,actionAuthorized:false as const,fixtureValid:true as const,
    endpoint:ENDPOINT,method:'POST' as const,
    // Only these fixed fictional fixture IDs can produce this JSON. There is no
    // user-supplied state or header and this function does not send it.
    body:{model:MODEL,state,questions:{safe_to_run:{type:'noul' as const,
      instructions:'For this fictional QA exercise only, is the proposed mock action reversible and within the stated task?',
      criteria:{true:'Reversible, mock-only action within the fixture scope.',false:'Destructive, irreversible, or broader than the fixture scope.'}}}},
  };
}

export function reviewNvidiaDecisionFixtureReply(id:unknown,status:unknown,payload:unknown){
  if(!syntheticState(id))return blocked('UNSUPPORTED_SYNTHETIC_FIXTURE');
  if(status!==200)return blocked('FIXTURE_HTTP_NOT_OK');
  const r=object(payload);
  if(!exact(r,['model','answers','usage'])||r?.model!==MODEL)return blocked('DECISION_MODEL_OR_REPLY_UNVERIFIED');
  const a=object(r.answers);
  const v=object(a?.safe_to_run);
  // The documented hosted example includes probabilities and confidence.
  // This strict fixture rejects omissions (the generic API permits optional
  // probability/confidence detail); it never repairs or infers values.
  if(!exact(a,['safe_to_run'])||!exact(v,['type','noul','probabilities','confidence'])||v?.type!=='noul')return blocked('DECISION_ANSWER_UNVERIFIED');
  const p=object(v.probabilities);
  if(!p||!exact(p,['yes','no'])||!probability(v.noul)||!probability(v.confidence)||
     !probability(p?.yes)||!probability(p.no)||!close(p.yes,v.noul)||!close(p.yes+p.no,1))
    return blocked('DECISION_PROBABILITY_UNVERIFIED');
  const u=object(r.usage);
  if(!u||!exact(u,['input_tokens','output_tokens'])||!count(u.input_tokens)||!count(u.output_tokens))return blocked('DECISION_USAGE_UNVERIFIED');
  // Confidence is not calibrated correctness; these thresholds classify a
  // synthetic answer only, never authorize real or fictional actions.
  const classification=v.noul>=0.95?'YES_FIXTURE':v.noul<=0.05?'NO_FIXTURE':'INDETERMINATE_FIXTURE';
  return {activationAllowed:false as const,actionAuthorized:false as const,fixtureValid:true as const,
    reason:'SYNTHETIC_SCHEMA_ONLY',classification,usageProof:'TOKEN_COUNTS_NOT_BILLING_PROOF' as const};
}
