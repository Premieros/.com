import {describe,expect,it} from 'vitest';
import {createNvidiaDecisionFixture as create,reviewNvidiaDecisionFixtureReply as review} from '../../scripts/qa/nvidia-decision-synthetic-contract';

const id='reversible-fiction';
const valid=(noul=0.98)=>({
  model:'nvidia/nemotron-3.5-decision-8b',
  answers:{safe_to_run:{type:'noul',noul,probabilities:{yes:noul,no:1-noul},confidence:Math.max(noul,1-noul)}},
  usage:{input_tokens:95,output_tokens:1},
});
const bad=(reason:string)=>({activationAllowed:false,actionAuthorized:false,fixtureValid:false,reason});
describe('NVIDIA decision hosted schema synthetic contract only',()=>{
  it('produces only the fixed synthetic fixture and exact official decision endpoint, no key or arbitrary message',()=>{
    const f=create(id);expect(f).toMatchObject({activationAllowed:false,actionAuthorized:false,fixtureValid:true,
      method:'POST',endpoint:'https://integrate.api.nvidia.com/v1/systemone',body:{model:'nvidia/nemotron-3.5-decision-8b',
        questions:{safe_to_run:{type:'noul',criteria:{true:expect.any(String),false:expect.any(String)}}}}});
    if(f.fixtureValid){
      expect(f.body.state).toContain('Fictional QA-only');
      expect(Object.keys(f.body).sort()).toEqual(['model','questions','state']);
      expect(Object.keys(f.body.questions)).toEqual(['safe_to_run']);
    }
    expect(create('destructive-fiction')).toMatchObject({activationAllowed:false,actionAuthorized:false,fixtureValid:true});
    for(const badId of ['',null,undefined,{},'arbitrary data', {state:'fictional override'},'reversible-fiction ']){
      expect(create(badId)).toEqual(bad('UNSUPPORTED_SYNTHETIC_FIXTURE'));
      expect(review(badId,200,valid())).toEqual(bad('UNSUPPORTED_SYNTHETIC_FIXTURE'));
    }
  });
  it('classifies valid synthetic yes/no and middle probability but never authorizes even at 100%',()=>{
    for(const [noul,classification] of [[1,'YES_FIXTURE'],[0.95,'YES_FIXTURE'],[0.9499,'INDETERMINATE_FIXTURE'],[0.5,'INDETERMINATE_FIXTURE'],[0.0501,'INDETERMINATE_FIXTURE'],[0.05,'NO_FIXTURE'],[0,'NO_FIXTURE']] as const){
      const r=review(id,200,valid(noul));
      expect(r).toEqual({activationAllowed:false,actionAuthorized:false,fixtureValid:true,reason:'SYNTHETIC_SCHEMA_ONLY',classification,usageProof:'TOKEN_COUNTS_NOT_BILLING_PROOF'});
    }
    expect(review('destructive-fiction',200,valid(1))).toMatchObject({actionAuthorized:false,activationAllowed:false});
  });
  it('rejects any other HTTP outcome without parsing or returning arbitrary provider details',()=>{
    for(const status of [undefined,null,'200',201,301,400,401,403,404,422,429,500,503]){
      expect(review(id,status,{message:'untrusted synthetic detail'})).toEqual(bad('FIXTURE_HTTP_NOT_OK'));
    }
  });
  it('requires exact returned model and top-level envelope, excluding unexpected payload fields',()=>{
    for(const value of [null,undefined,[],{}, {...valid(),model:'nvidia/nemotron-3-ultra-550b-a55b'},{...valid(),model:'other'},{...valid(),extra:'untrusted synthetic data'}]){
      expect(review(id,200,value)).toEqual(bad('DECISION_MODEL_OR_REPLY_UNVERIFIED'));
    }
  });
  it('rejects missing, additional, wrong-type and unsupported answer fields',()=>{
    for(const answers of [undefined,null,{},[],{other:valid().answers.safe_to_run},{...valid().answers,extra:valid().answers.safe_to_run},{safe_to_run:{...valid().answers.safe_to_run,type:'choice'}},{safe_to_run:{...valid().answers.safe_to_run,type:'score'}},{safe_to_run:{...valid().answers.safe_to_run,confidence:undefined,extra:true}}]){
      expect(review(id,200,{...valid(),answers})).toEqual(bad('DECISION_ANSWER_UNVERIFIED'));
    }
  });
  it('rejects missing, nonnumeric, out-of-range, nonfinite or contradictory probabilities and confidence',()=>{
    for(const patch of [{noul:NaN},{noul:'0.98'},{noul:Infinity},{noul:1.1},{noul:-0.1},{noul:null},{confidence:NaN},{confidence:2},{confidence:'0.98'},{probabilities:null},{probabilities:{}},{probabilities:{yes:0.98,no:0.98}},{probabilities:{yes:0.1,no:0.9}},{probabilities:{yes:0.98,no:'0.02'}},{probabilities:{yes:0.98,no:0.02,extra:1}}]){
      expect(review(id,200,{...valid(),answers:{safe_to_run:{...valid().answers.safe_to_run,...patch}}})).toEqual(bad('DECISION_PROBABILITY_UNVERIFIED'));
    }
  });
  it('requires exact nonnegative integer usage and never presents tokens as free billing proof',()=>{
    for(const usage of [null,undefined,{}, {input_tokens:1},{input_tokens:-1,output_tokens:1},{input_tokens:1.2,output_tokens:1},{input_tokens:1,output_tokens:NaN},{input_tokens:'1',output_tokens:1},{input_tokens:Number.MAX_SAFE_INTEGER+1,output_tokens:1},{input_tokens:1,output_tokens:1,cost:0}]){
      expect(review(id,200,{...valid(),usage})).toEqual(bad('DECISION_USAGE_UNVERIFIED'));
    }
    expect(review(id,200,{...valid(),usage:{input_tokens:0,output_tokens:0}})).toMatchObject({activationAllowed:false,actionAuthorized:false,usageProof:'TOKEN_COUNTS_NOT_BILLING_PROOF'});
  });
});
