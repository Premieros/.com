'use strict';
// Isolated operator-owned lab only. No production authority or credential is
// accepted. Approval is explicit at the native UI; signed protocol unchanged.
const crypto=require('node:crypto');
const {requestLink}=require('./desktop-link.cjs');
const {validateFirstLink}=require('./hub-security.cjs');
const {hash}=require('./link-proof.cjs');
const {MANAGER}=require('./local-lab-issuer.cjs');
const {ORIGIN,createLabLoopbackFetch}=require('./lab-loopback-fetch.cjs');
const scopeOK=(scope)=>scope?.organizationId==='pilot-513-local-only'&&/^pilot-513-local-[a-f0-9]{16}$/.test(scope.branchId)&&scope.userId==='local-lab-manager';
function verifyScope(config,identity){
 if(!scopeOK(config?.scope)||!/^[a-f0-9]{64}$/.test(config.pin)||!identity||
    identity.organizationId!==config.scope.organizationId||identity.branchId!==config.scope.branchId||
    identity.userId!==config.scope.userId||identity.issuerFingerprint!==config.pin)
  throw Error('LAB_IDENTITY_SCOPE_MISMATCH');
}
async function onboardLocalLab({config,store,issuer,confirm,request,now=Date.now}){
 if(!scopeOK(config?.scope)||!/^[a-f0-9]{64}$/.test(config.pin))throw Error('LAB_IDENTITY_SCOPE_MISMATCH');
 const existing=store.describe();
 if(existing){verifyScope(config,existing);return {kind:'existing',identity:existing};}
 if(typeof confirm!=='function'||await confirm()!==true)return {kind:'cancelled'};
 const pending=store.prepareOnlineLink(ORIGIN,config.pin);
 const call=request||((proof)=>requestLink(proof,{fetchImpl:createLabLoopbackFetch(config.root,config.caPin)}));
 const began=await call(store.onlineLinkProof('begin'));
 if(!['pending','review'].includes(began.kind))throw Error('LAB_LINK_UNCONFIRMED');
 const input={branchId:config.scope.branchId,code:pending.code,origin:ORIGIN};
 try{
  const inspected=await issuer.inspectLink(MANAGER,input);
  if(inspected.fingerprint!==pending.fingerprint||inspected.branchId!==config.scope.branchId||inspected.organizationId!==config.scope.organizationId)
   throw Error('LAB_IDENTITY_SCOPE_MISMATCH');
  await issuer.approveLink(MANAGER,{...input,fingerprint:pending.fingerprint});
 }catch(e){
  // This is the only recovery case. The same signed one-use result can be
  // retrieved after a lost response or app restart, but not issued again.
  if(e?.message!=='HUB_LINK_ALREADY_USED')throw e;
 }
 const answer=await call(store.onlineLinkProof('poll'));
 if(answer.kind==='stopped')throw Error('HUB_CENTRALLY_SUSPENDED');
 if(answer.kind!=='approved')throw Error('LAB_LINK_UNCONFIRMED');
 const pub=crypto.createPublicKey({key:Buffer.from(answer.value.centralPublicKey,'base64url'),format:'der',type:'spki'});
 if(crypto.createHash('sha256').update(pub.export({format:'der',type:'spki'})).digest('hex')!==config.pin)
  throw Error('CENTRAL_KEY_PIN_MISMATCH');
 const approval=validateFirstLink(answer.value.approval,pub,{linkId:hash(pending.code),origin:ORIGIN,fingerprint:pending.fingerprint},now());
 if(approval.organizationId!==config.scope.organizationId||approval.branchId!==config.scope.branchId||approval.ownerId!==config.scope.userId)
  throw Error('LAB_IDENTITY_SCOPE_MISMATCH');
 const identity=store.installOnlineLink(answer.value);
 verifyScope(config,identity);
 return {kind:'linked',identity};
}
module.exports={onboardLocalLab,verifyScope};
