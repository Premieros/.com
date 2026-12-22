'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {loadOrCreate,startLab,MANAGER}=require('./local-lab-issuer.cjs');
const {createLabLoopbackFetch,ORIGIN}=require('./lab-loopback-fetch.cjs');
const {createProtectedHubStore}=require('./windows-identity.cjs');
const {requestLink}=require('./desktop-link.cjs');
const {onboardLocalLab}=require('./local-lab-onboarding.cjs');
const {requestMaintenance}=require('./desktop-maintenance.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
test('local-only issuer, real loopback HTTPS, fresh branch, one-use proof and terminal stop',async t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'local-lab-test-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const {issuePilotTls}=require('./pilot-tls-certificate.cjs');
 const issue=async()=>{
  const material=issuePilotTls('127.0.0.1');
  fs.writeFileSync(path.join(temp,'root.pem'),new crypto.X509Certificate(Buffer.from(material.root,'base64')).toString());
  fs.writeFileSync(path.join(temp,'leaf.pem'),new crypto.X509Certificate(Buffer.from(material.certificate,'base64')).toString());
  execFileSync('openssl',['verify','-x509_strict','-purpose','sslserver','-verify_ip','127.0.0.1','-CAfile','root.pem','leaf.pem'],{cwd:temp,stdio:'ignore'});
  return material;
 };
 const key=crypto.randomBytes(32);
 const protector={encrypt(text){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([c.update(text),c.final()]);return Buffer.concat([iv,c.getAuthTag(),body]);},
  decrypt(bytes){const c=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));c.setAuthTag(bytes.subarray(12,28));return Buffer.concat([c.update(bytes.subarray(28)),c.final()]).toString();}};
 const protect=async(mode,input)=>mode==='protect'?protector.encrypt(input):Buffer.from(protector.decrypt(input));
 const dir=path.join(temp,'issuer'),userData=path.join(temp,'hub');fs.mkdirSync(userData);
 const config=await loadOrCreate(dir,{protect,issue}),next=await loadOrCreate(dir,{protect,issue:async()=>{throw Error('Must not issue on restart');}});
 assert.deepEqual(config.scope,next.scope);assert.equal(config.pin,next.pin);
 assert.match(config.scope.branchId,/^pilot-513-local-/);
 const lab=await startLab(config);
 try{
  assert.throws(()=>createLabLoopbackFetch(config.root,'bad-pin'),/LAB_CA_NOT_APPROVED/);
  const fetchImpl=createLabLoopbackFetch(config.root,config.caPin);
  await assert.rejects(fetchImpl('https://example.invalid/api/local-hub/v1/hub/link',{method:'POST',body:'{}'}),/LAB_ORIGIN_REQUIRED/);
  const store=createProtectedHubStore({userData,protector});
  const cancelled=await onboardLocalLab({config,store,issuer:lab.issuer,confirm:async()=>false});
  assert.equal(cancelled.kind,'cancelled');assert.equal(store.pendingOnlineLink(),null);
  const pending=store.prepareOnlineLink(ORIGIN,config.pin);
  const payload={branchId:config.scope.branchId,code:pending.code,origin:ORIGIN};
  assert.equal((await requestLink(store.onlineLinkProof('begin'),{fetchImpl})).kind,'pending');
  await assert.rejects(lab.issuer.inspectLink(MANAGER,{...payload,branchId:'other_branch'}),/PILOT_ACCESS_DENIED/);
  const inspected=await lab.issuer.inspectLink(MANAGER,payload);assert.equal(inspected.fingerprint,pending.fingerprint);
  await lab.issuer.approveLink(MANAGER,{...payload,fingerprint:inspected.fingerprint});
  await assert.rejects(lab.issuer.approveLink(MANAGER,{...payload,fingerprint:inspected.fingerprint}),/HUB_LINK_ALREADY_USED/);
  // Simulate a lost response/closed app after the earlier approval. The new
  // one-action flow retrieves the original signed approval, not a new hub.
  const recovered=await onboardLocalLab({config,store,issuer:lab.issuer,confirm:async()=>true});
  assert.equal(recovered.kind,'linked');assert.equal(recovered.identity.hubFingerprint,pending.fingerprint);
  const same=await onboardLocalLab({config,store,issuer:lab.issuer,confirm:async()=>{throw Error('Must not prompt again');}});
  assert.equal(same.kind,'existing');
  await assert.rejects(onboardLocalLab({config:{...config,scope:{...config.scope,branchId:'pilot-513-local-0000000000000000'}},store,issuer:lab.issuer,confirm:async()=>true}),/LAB_IDENTITY_SCOPE_MISMATCH/);
  const r=createDesktopRuntime({store,userData,port:0});
  try{
   assert.equal((await r.start()).kind,'running');
   await lab.issuer.revoke(MANAGER,{branchId:config.scope.branchId,kind:'hub',targetId:store.load().hubId});
   assert.equal((await lab.issuer.status(MANAGER,config.scope.branchId)).suspensionReceived,false);
   const stop=await requestMaintenance(store.maintenanceRequest(),{fetchImpl});assert.equal(stop.kind,'received');
   assert.equal((await r.applyAuthority(stop.value)).code,'HUB_CENTRALLY_SUSPENDED');
   const ack=await r.prepareSuspensionAck();
   assert.equal((await requestMaintenance(ack,{fetchImpl})).value.acknowledged,true);
   assert.equal((await lab.issuer.status(MANAGER,config.scope.branchId)).suspensionReceived,true);
   assert.throws(()=>store.load(),/HUB_CENTRALLY_SUSPENDED/);
   const stopped=await onboardLocalLab({config,store,issuer:lab.issuer,confirm:async()=>{throw Error('Stopped identity must not prompt');}});
   assert.equal(stopped.identity.suspended,true);
  }finally{await r.stop();}
 }finally{await lab.close();}
});
