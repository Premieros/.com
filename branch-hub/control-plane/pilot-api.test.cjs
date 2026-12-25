'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createPilotApi}=require('./pilot-api.cjs');
const {createPilotIssuer,challengeBytes}=require('./issuer.cjs');
const origin='https://pilot.example.test',prefix=origin+'/api/local-hub/v1/';
const admin='manager.session.jwt',cashier='cashier.session.jwt';
function request(route,data,token=admin,headers={},method='POST'){
 return new Request(prefix+route,{method,headers:{origin,authorization:'Bearer '+token,'content-type':'application/json',...headers},
  ...(method==='POST'?{body:JSON.stringify(data)}:{})});
}
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-api-'));
 const actor={organizationId:'org_001',branchId:'branch_001',userId:'manager_001',canManage:true,pilotEnabled:true,permissions:['hub.integrity.read']};
 const issuer=createPilotIssuer({registryPath:path.join(dir,'registry.sqlite'),signingKey:crypto.generateKeyPairSync('ed25519').privateKey,
  now:()=>1797768000000,authorizeOnline:async(token,branchId)=>branchId===actor.branchId?(token===admin?actor:token===cashier?{...actor,userId:'cashier_001',canManage:false}:null):null});
 t.after(()=>{issuer.close();fs.rmSync(dir,{recursive:true,force:true});});
 return {api:createPilotApi({enabled:true,issuer,origin}),issuer};
}
test('API disabled by default, exact HTTPS origin and authentication, bounded JSON only',async t=>{
 const {api}=setup(t);
 assert.equal((await createPilotApi()(request('admin/status',{}))).status,404);
 assert.throws(()=>createPilotApi({enabled:true,origin:'http://example.test',issuer:{}}),/PILOT_HTTPS_CONFIG_REQUIRED/);
 for(const [req,status] of [
  [request('admin/status',{branchId:'branch_001'},admin,{origin:'https://wrong.example.test'}),403],
  [request('admin/status',{branchId:'branch_001'},'invalid'),401],
  [request('admin/status',{branchId:'branch_001'},admin,{},'GET'),405],
  [request('admin/status',{branchId:'branch_001'},admin,{'content-type':'text/plain'}),415],
  [request('admin/status',{branchId:'branch_001',padding:'x'.repeat(4097)}),413],
  [request('admin/status',{branchId:'branch_001',role:'super_admin'}),400],
  [request('admin/status',{branchId:'branch_001'},cashier),403],
  [request('admin/status',{branchId:'branch_002'}),403],
  [request('admin/unknown',{branchId:'branch_001'}),404]
 ])assert.equal((await api(req)).status,status);
});
test('protected API shows pending proof, explicit decision then fresh proof; no secret in list',async t=>{
 const {api}=setup(t),branchId='branch_001',key=crypto.generateKeyPairSync('ed25519');
 const submit=async()=>{
  const c=await (await api(request('begin',{kind:'hub',branchId,publicKey:key.publicKey.export({format:'der',type:'spki'}).toString('base64url')}))).json();
  return (await api(request('complete',{challengeId:c.id,proof:crypto.sign(null,challengeBytes(c),key.privateKey).toString('base64url')}))).json();
 };
 const pending=await submit();assert.equal(pending.pending,true);
 const view=await api(request('admin/status',{branchId}));
 assert.equal(view.headers.get('cache-control'),'no-store, private');assert.equal(view.headers.get('access-control-allow-origin'),null);
 const state=await view.json();assert.equal(state.status.registered,false);assert.equal(state.pairings.length,1);
 assert.equal(state.pairings[0].publicKey,undefined);
 const decision={branchId,requestId:pending.requestId,fingerprint:pending.fingerprint,decision:'approve'};
 assert.equal((await api(request('admin/decide',decision,cashier))).status,403);
 assert.deepEqual(await (await api(request('admin/decide',decision))).json(),{requestId:pending.requestId,state:'approved'});
 assert.ok((await submit()).enrollment);
});
test('unknown server or commit error is not reported as completed and details are redacted',async()=>{
 const api=createPilotApi({enabled:true,origin,issuer:{decidePairing:async()=>{throw Error('secret internal database error');}}});
 const res=await api(request('admin/decide',{}));
 assert.equal(res.status,503);assert.deepEqual(await res.json(),{error:'LOCAL_HUB_RESULT_UNCONFIRMED'});
});
