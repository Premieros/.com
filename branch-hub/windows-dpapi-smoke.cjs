'use strict';
// Electron main-process smoke, executed in three separate processes by the Windows CI runner.
const {app,safeStorage}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createProtectedHubStore,createWindowsProtector}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {createPilotIssuer}=require('./control-plane/issuer.cjs');
const {verifyMaintenance}=require('./maintenance-proof.cjs');
const [phase,root]=process.argv.slice(-2);
const userData=path.join(root,'electron-profile');
const BASE=1797768000000,ORIGIN='https://pilot.example.test';
const scope={organizationId:'org_dpapi_lab',branchId:'branch_dpapi_lab',userId:'manager_dpapi_lab'};
fs.mkdirSync(userData,{recursive:true});
app.setPath('userData',userData);
app.whenReady().then(async()=>{
 assert.equal(process.platform,'win32');
 const store=createProtectedHubStore({userData,protector:createWindowsProtector(safeStorage),now:()=>BASE});
 const reference=path.join(root,'public-reference.json');
 const protectedFile=path.join(userData,'authority','identity.dpapi');
 if(phase==='create'){
  const keys=crypto.generateKeyPairSync('ed25519'),bytes=keys.publicKey.export({type:'spki',format:'der'});
  store.initialize({...scope,centralPublicKey:bytes.toString('base64url'),renewalOrigin:ORIGIN},crypto.createHash('sha256').update(bytes).digest('hex'),ORIGIN);
  const issuer=createPilotIssuer({registryPath:path.join(root,'test-central.sqlite'),signingKey:keys.privateKey,now:()=>BASE,
   authorizeOnline:async(session,branchId)=>session==='lab'&&branchId===scope.branchId?{...scope,pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}:null});
  try{
   const request=store.registrationRequest();
   let challenge=await issuer.begin('lab',request);
   const pending=await issuer.complete('lab',store.signChallenge(challenge));
   assert.equal(pending.pending,true);
   await issuer.decidePairing('lab',{branchId:scope.branchId,requestId:pending.requestId,fingerprint:pending.fingerprint,decision:'approve'});
   challenge=await issuer.begin('lab',request);
   store.installEnrollment(await issuer.complete('lab',store.signChallenge(challenge)));
   const hubId=store.load().hubId,maintenance=store.maintenanceRequest();
   await issuer.revoke('lab',{branchId:scope.branchId,kind:'hub',targetId:hubId});
   const stop=await issuer.maintenance(maintenance);
   fs.writeFileSync(reference,JSON.stringify({request,hubId,maintenance,stop}),{flag:'wx'});
  }finally{issuer.close();}
 }else if(phase==='reopen'){
  const expected=JSON.parse(fs.readFileSync(reference,'utf8'));
  assert.deepEqual(store.registrationRequest(),expected.request);
  assert.equal(store.load().hubId,expected.hubId);
  const request=store.maintenanceRequest();
  assert.equal(verifyMaintenance(request,BASE),verifyMaintenance(expected.maintenance,BASE));
  assert.equal(request.origin,ORIGIN);assert.notEqual(request.nonce,expected.maintenance.nonce);
 }else{
  assert.equal(phase,'stopped');
  assert.equal(store.describe().suspended,true);
  assert.throws(()=>store.load(),/HUB_CENTRALLY_SUSPENDED/);
 }
 const ciphertext=fs.readFileSync(protectedFile);
 assert.equal(ciphertext.includes(Buffer.from('privateKey')),false);
 assert.equal(ciphertext.includes(Buffer.from(scope.branchId)),false);
 const runtime=createDesktopRuntime({store,userData,port:0,now:()=>BASE});
 try{
  const state=await runtime.start();
  if(phase==='stopped'){assert.equal(state.kind,'blocked');assert.equal(state.code,'HUB_CENTRALLY_SUSPENDED');}
  else{assert.equal(state.kind,'running');
  assert.equal((await fetch('http://127.0.0.1:'+state.port+'/health')).status,200);
  assert.equal((await fetch('http://127.0.0.1:'+state.port+'/api/v1/jobs',{headers:{authorization:'Bearer '+'x'.repeat(40)}})).status,401);
  if(phase==='reopen'){
   const expected=JSON.parse(fs.readFileSync(reference,'utf8'));
   const stopped=await runtime.applyAuthority(expected.stop);
   assert.equal(stopped.code,'HUB_CENTRALLY_SUSPENDED');
   await assert.rejects(fetch('http://127.0.0.1:'+state.port+'/health'));
  }}
 }finally{await runtime.stop();}
 if(phase==='stopped'){
  fs.writeFileSync(protectedFile,Buffer.from('invalid encrypted identity'));
  assert.throws(()=>store.load(),/PROTECTED_IDENTITY_UNREADABLE/);
 }
 console.log('Windows DPAPI smoke passed: '+phase);app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
