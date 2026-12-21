'use strict';
// Electron main-process smoke, executed in three separate processes by the Windows CI runner.
const {app,safeStorage}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createProtectedHubStore,createWindowsProtector}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {createPilotIssuer}=require('./control-plane/issuer.cjs');
const {createPilotApi}=require('./control-plane/pilot-api.cjs');
const {requestLink}=require('./desktop-link.cjs');
const {requestMaintenance}=require('./desktop-maintenance.cjs');
const {verifyMaintenance}=require('./maintenance-proof.cjs');
const {createWindowsLanStore}=require('./windows-lan.cjs');
const {network}=require('./lan-preview.cjs');
const os=require('node:os'),https=require('node:https');
const [phase,root]=process.argv.slice(-2);
const userData=path.join(root,'electron-profile');
const BASE=1797768000000,ORIGIN='https://pilot.example.test';
const scope={organizationId:'org_dpapi_lab',branchId:'pilot-513-lan-'+crypto.createHash('sha256').update(root).digest('hex').slice(0,12),userId:'manager_dpapi_lab'};
fs.mkdirSync(userData,{recursive:true});
app.setPath('userData',userData);
app.whenReady().then(async()=>{
 assert.equal(process.platform,'win32');
 const protector=createWindowsProtector(safeStorage);
 const store=createProtectedHubStore({userData,protector,now:()=>BASE});
 const lanStore=createWindowsLanStore({userData,protector});
 const localUiDir=path.join(__dirname,'local-ui');
 const lanRef=path.join(root,'lan-public-reference.json');
 const addresses=Object.values(os.networkInterfaces()).flat().filter(Boolean).map(x=>x.address).filter(x=>{try{return network(x);}catch{return false;}});
 assert.ok(addresses.length,'Windows runner requires a bounded private IPv4 interface');
 const address=phase==='create'?addresses[0]:JSON.parse(fs.readFileSync(lanRef,'utf8')).address;
 const request=(url,ca)=>new Promise((resolve,reject)=>https.get(url,{ca,timeout:5000},res=>{res.resume();res.once('end',()=>resolve(res.statusCode));}).on('timeout',function(){this.destroy(Error('LAN_TEST_TIMEOUT'));}).on('error',reject));

 const reference=path.join(root,'public-reference.json');
 const centralFixture=path.join(root,'test-central-key.pem');
 const issuerFor=key=>createPilotIssuer({registryPath:path.join(root,'test-central.sqlite'),signingKey:key,now:()=>BASE,
  authorizeOnline:async(session,branchId)=>session==='lab.manager.jwt'&&branchId===scope.branchId?{...scope,pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}:null});
 const apiFor=issuer=>createPilotApi({enabled:true,linkEnabled:true,maintenanceEnabled:true,origin:ORIGIN,issuer});
 const nativeFetch=issuer=>(url,options)=>apiFor(issuer)(new Request(url,options));
 const protectedFile=path.join(userData,'authority','identity.dpapi');
 if(phase==='create'){
  const keys=crypto.generateKeyPairSync('ed25519'),bytes=keys.publicKey.export({type:'spki',format:'der'});
  // Ephemeral issuer key only for this isolated runner to reopen test registry
  // in a different process. Never a production credential or device export.
  fs.writeFileSync(centralFixture,keys.privateKey.export({format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600});
  const pending=store.prepareOnlineLink(ORIGIN,crypto.createHash('sha256').update(bytes).digest('hex'));
  const issuer=issuerFor(keys.privateKey);
  try{
   const send=async(route,body)=>apiFor(issuer)(new Request(ORIGIN+'/api/local-hub/v1/admin/'+route,{method:'POST',
    headers:{origin:ORIGIN,'content-type':'application/json',authorization:'Bearer lab.manager.jwt'},body:JSON.stringify(body)}));
   const proof=store.onlineLinkProof('begin');
   assert.equal((await requestLink(proof,{fetchImpl:nativeFetch(issuer)})).kind,'pending');
   assert.equal((await requestLink(proof,{fetchImpl:nativeFetch(issuer)})).kind,'review');
   assert.equal((await send('link/inspect',{branchId:'other_branch',code:pending.code})).status,403);
   const body={branchId:scope.branchId,code:pending.code};
   const inspected=await (await send('link/inspect',body)).json();
   assert.equal(inspected.fingerprint,pending.fingerprint);
   assert.equal((await send('link/approve',{...body,fingerprint:pending.fingerprint})).status,200);
   assert.equal((await send('link/approve',{...body,fingerprint:pending.fingerprint})).status,409);
   const answer=await requestLink(store.onlineLinkProof('poll'),{fetchImpl:nativeFetch(issuer)});
   assert.equal(answer.kind,'approved');
   const identity=store.installOnlineLink(answer.value);
   assert.equal(identity.branchId,scope.branchId);
   const hubId=store.load().hubId,maintenance=store.maintenanceRequest(),request=store.registrationRequest();
   assert.equal((await issuer.revoke('lab.manager.jwt',{branchId:scope.branchId,kind:'hub',targetId:hubId})).deliveryPending,true);
   assert.equal((await issuer.status('lab.manager.jwt',scope.branchId)).suspensionReceived,false);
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
 const runtime=createDesktopRuntime({store,userData,port:0,lanPort:0,lanStore,localUiDir,now:()=>BASE});
 try{
  const state=await runtime.start();
  if(phase==='stopped'){assert.equal(state.kind,'blocked');assert.equal(state.code,'HUB_CENTRALLY_SUSPENDED');await assert.rejects(runtime.enableLan(address),/LAN_AUTHORITY_REQUIRED/);}
  else{assert.equal(state.kind,'running');assert.equal(state.lan,undefined);
  const lanState=await runtime.enableLan(address),publicRoot=runtime.publicLanCertificate();
  assert.equal(await request(lanState.lan.url,publicRoot),200);
  assert.equal(await request(new URL('/api/v1/jobs',lanState.lan.url),publicRoot),404);
  await assert.rejects(request(lanState.lan.url,undefined),/certificate|issuer/i);
  if(phase==='create')fs.writeFileSync(lanRef,JSON.stringify({address,fingerprint:lanState.lan.issuerFingerprint}),{flag:'wx'});
  else assert.equal(lanState.lan.issuerFingerprint,JSON.parse(fs.readFileSync(lanRef,'utf8')).fingerprint);
  const lanFile=path.join(userData,'lan-authority',fs.readdirSync(path.join(userData,'lan-authority'))[0]);
  assert.equal(fs.readFileSync(lanFile).includes(Buffer.from('PRIVATE KEY')),false);
  assert.equal((await fetch('http://127.0.0.1:'+state.port+'/health')).status,200);
  assert.equal((await fetch('http://127.0.0.1:'+state.port+'/api/v1/jobs',{headers:{authorization:'Bearer '+'x'.repeat(40)}})).status,401);
  if(phase==='reopen'){
   const expected=JSON.parse(fs.readFileSync(reference,'utf8'));
   const stopped=await runtime.applyAuthority(expected.stop);
   assert.equal(stopped.code,'HUB_CENTRALLY_SUSPENDED');
   await assert.rejects(fetch('http://127.0.0.1:'+state.port+'/health'));
   await assert.rejects(request(lanState.lan.url,publicRoot));
  }}
 }finally{await runtime.stop();}
 if(phase==='stopped'){
  assert.ok(fs.existsSync(path.join(userData,'branch-data','branch-hub.sqlite')));
  const issuer=issuerFor(crypto.createPrivateKey(fs.readFileSync(centralFixture)));
  try{
   assert.equal((await issuer.status('lab.manager.jwt',scope.branchId)).suspensionReceived,false);
   const ack=await runtime.prepareSuspensionAck();
   assert.equal((await requestMaintenance(ack,{fetchImpl:nativeFetch(issuer)})).value.acknowledged,true);
   assert.equal((await issuer.status('lab.manager.jwt',scope.branchId)).suspensionReceived,true);
   await assert.rejects(issuer.maintenance(ack),/HUB_MAINTENANCE_REPLAY/);
  }finally{issuer.close();}
  // Corruption test at end, only on the isolated disposable fixture.
  fs.writeFileSync(protectedFile,Buffer.from('invalid encrypted identity'));
  assert.throws(()=>store.load(),/PROTECTED_IDENTITY_UNREADABLE/);
 }
 console.log('Windows DPAPI smoke passed: '+phase);app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
