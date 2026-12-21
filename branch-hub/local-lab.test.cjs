'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {loadOrCreate,startLab,MANAGER}=require('./local-lab-issuer.cjs');
const {createLabLoopbackFetch,ORIGIN}=require('./lab-loopback-fetch.cjs');
const {createProtectedHubStore}=require('./windows-identity.cjs');
const {requestLink}=require('./desktop-link.cjs');
const {requestMaintenance}=require('./desktop-maintenance.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
test('local-only issuer, real loopback HTTPS, fresh branch, one-use proof and terminal stop',async t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'local-lab-test-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const openssl=(...args)=>execFileSync('openssl',args,{cwd:temp,stdio:'ignore'});
 openssl('req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','2','-subj','/CN=local lab test CA',
  '-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout','root.key','-out','root.pem');
 openssl('req','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-keyout','leaf.key','-out','leaf.csr');
 fs.writeFileSync(path.join(temp,'leaf.ext'),'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
 openssl('x509','-req','-in','leaf.csr','-CA','root.pem','-CAkey','root.key','-CAcreateserial','-days','1','-sha256','-extfile','leaf.ext','-out','leaf.pem');
 const passphrase=crypto.randomBytes(32).toString('hex');
 openssl('pkcs12','-export','-in','leaf.pem','-inkey','leaf.key','-out','leaf.pfx','-passout','pass:'+passphrase);
 fs.rmSync(path.join(temp,'root.key'));
 const read=n=>fs.readFileSync(path.join(temp,n));
 const issue=async()=>({root:new crypto.X509Certificate(read('root.pem')).raw.toString('base64'),certificate:new crypto.X509Certificate(read('leaf.pem')).raw.toString('base64'),pfx:read('leaf.pfx').toString('base64'),passphrase});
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
  const store=createProtectedHubStore({userData,protector}),pending=store.prepareOnlineLink(ORIGIN,config.pin);
  const payload={branchId:config.scope.branchId,code:pending.code,origin:ORIGIN};
  assert.equal((await requestLink(store.onlineLinkProof('begin'),{fetchImpl})).kind,'pending');
  await assert.rejects(lab.issuer.inspectLink(MANAGER,{...payload,branchId:'other_branch'}),/PILOT_ACCESS_DENIED/);
  const inspected=await lab.issuer.inspectLink(MANAGER,payload);assert.equal(inspected.fingerprint,pending.fingerprint);
  await lab.issuer.approveLink(MANAGER,{...payload,fingerprint:inspected.fingerprint});
  await assert.rejects(lab.issuer.approveLink(MANAGER,{...payload,fingerprint:inspected.fingerprint}),/HUB_LINK_ALREADY_USED/);
  const answer=await requestLink(store.onlineLinkProof('poll'),{fetchImpl});assert.equal(answer.kind,'approved');store.installOnlineLink(answer.value);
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
  }finally{await r.stop();}
 }finally{await lab.close();}
});
