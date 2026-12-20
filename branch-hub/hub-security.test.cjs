'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createHub}=require('./server.cjs');
const {requestBytes}=require('./hub-security.cjs');
const central=crypto.generateKeyPairSync('ed25519');
const hubKeys=crypto.generateKeyPairSync('ed25519');
const device=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const otherDevice=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const baseTime=Date.parse('2026-12-20T12:00:00Z'),HOUR=3600000;
const binding={organizationId:'org_001',branchId:'branch_001',hubId:'hub_001',epoch:7};
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const encode=(claim,key=central.privateKey)=>{
 const bytes=Buffer.from(JSON.stringify(claim));
 return bytes.toString('base64url')+'.'+crypto.sign(null,bytes,key).toString('base64url');
};
const enrollment=(changes={})=>encode({format:1,type:'hub-enrollment',...binding,
 hubKeyFingerprint:digest(hubKeys.publicKey.export({format:'der',type:'spki'})),
 issuedAt:baseTime-HOUR,expiresAt:baseTime+6*HOUR,...changes});
const revocations=(changes={})=>encode({format:1,type:'hub-revocations',...binding,
 sequence:1,issuedAt:baseTime-HOUR,expiresAt:baseTime+5*HOUR,grantIds:[],deviceIds:[],userIds:[],...changes});
const grant=(changes={},key=device.publicKey)=>encode({format:1,type:'hub-user-grant',...binding,
 grantId:'grant_001',deviceId:'device_001',userId:'cashier_001',
 devicePublicKey:key.export({format:'der',type:'spki'}).toString('base64url'),
 permissions:['hub.receipts.write','hub.receipts.read','hub.jobs.write','hub.jobs.read','hub.sync.read'],
 issuedAt:baseTime-HOUR,expiresAt:baseTime+4*HOUR,...changes});
const options=(overrides={})=>({trustedPublicKey:central.publicKey,hubPrivateKey:hubKeys.privateKey,
 enrollment:enrollment(),revocations:revocations(),now:()=>baseTime,...overrides});
const setup=(t,security=options(),extra={})=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-signed-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return {host:'127.0.0.1',port:0,organizationId:binding.organizationId,branchId:binding.branchId,dataDir:dir,security,...extra};
};
const body=()=>({organizationId:'org_001',branchId:'branch_001',deviceId:'device_001',
 idempotencyKey:'receipt-signed-001',totalMinor:1250,currency:'EGP',receipt:{description:'synthetic receipt'}});
const auth=(method,url,payload,changes={})=>{
 const envelope=changes.envelope||grant(),timestamp=changes.timestamp??baseTime,
 nonce=changes.nonce||crypto.randomBytes(16).toString('base64url');
 const bytes=payload?Buffer.from(JSON.stringify(payload)):Buffer.alloc(0);
 const signature=crypto.sign('sha256',requestBytes(envelope,method,url,bytes,timestamp,nonce),
  {key:changes.key||device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 return {authorization:'PremierGrant '+envelope,'x-premier-request-time':String(timestamp),
  'x-premier-request-nonce':nonce,'x-premier-request-signature':signature};
};
const request=(port,method,url,payload,headers={})=>new Promise((resolve,reject)=>{
 const bytes=payload?Buffer.from(JSON.stringify(payload)):Buffer.alloc(0);
 const req=http.request({hostname:'127.0.0.1',port,method,path:url,
   headers:{'content-type':'application/json',...(method==='POST'?{'content-length':bytes.length}:{}),...headers}},res=>{
   let data='';res.on('data',c=>data+=c);res.on('end',()=>resolve({status:res.statusCode,data:data?JSON.parse(data):null,headers:res.headers}));});
 req.on('error',reject);req.end(bytes.length?bytes:undefined);
});
test('signed enrollment + user/device grant authorize a draft receipt and preserve verified actor',async t=>{
 const config=setup(t);let hub=createHub(config);
 try{
  let {port}=await hub.listen();const item=body(),url='/api/v1/receipts';
  assert.equal((await request(port,'POST',url,item,{authorization:'Bearer shared-token'})).status,401);
  const first=await request(port,'POST',url,item,auth('POST',url,item));
  assert.equal(first.status,201);
  assert.equal(hub.db.prepare('SELECT created_by_user_id FROM local_receipts').get().created_by_user_id,'cashier_001');
  const outbox=JSON.parse(hub.db.prepare('SELECT payload FROM sync_outbox').get().payload);
  assert.equal(outbox.createdByUserId,'cashier_001');
  await hub.close();hub=null;hub=createHub(config);({port}=await hub.listen());
  const retry=await request(port,'POST',url,item,auth('POST',url,item));
  assert.equal(retry.status,200);assert.equal(retry.data.receiptId,first.data.receiptId);
  assert.equal(hub.db.prepare('SELECT count(*) n FROM sync_outbox').get().n,1);
 }finally{if(hub)await hub.close();}
});
test('exact proof is one-use even after restart; same business operation may retry with fresh proof',async t=>{
 const config=setup(t);let hub=createHub(config);
 try{
  let {port}=await hub.listen(),item=body(),url='/api/v1/receipts',headers=auth('POST',url,item);
  assert.equal((await request(port,'POST',url,item,headers)).status,201);
  const duplicate=await request(port,'POST',url,item,headers);assert.equal(duplicate.data.error,'REQUEST_PROOF_REPLAY');
  await hub.close();hub=null;hub=createHub(config);({port}=await hub.listen());
  const replay=await request(port,'POST',url,item,headers);assert.equal(replay.data.error,'REQUEST_PROOF_REPLAY');
  assert.equal((await request(port,'POST',url,item,auth('POST',url,item))).status,200);
 }finally{if(hub)await hub.close();}
});
test('rejects wrong branch/organization, wrong signing device, changed body and path',async t=>{
 const hub=createHub(setup(t));
 try{
  const {port}=await hub.listen(),item=body(),url='/api/v1/receipts';
  for(const changes of [{branchId:'branch_002'},{organizationId:'org_002'},{hubId:'hub_002'},{epoch:6}]){
   const r=await request(port,'POST',url,item,auth('POST',url,item,{envelope:grant(changes)}));
   assert.equal(r.status,403);assert.equal(r.data.error,'OFFLINE_GRANT_SCOPE_MISMATCH');
  }
  assert.equal((await request(port,'POST',url,item,auth('POST',url,item,{key:otherDevice.privateKey}))).data.error,'INVALID_REQUEST_SIGNATURE');
  assert.equal((await request(port,'POST',url,{...item,totalMinor:999},auth('POST',url,item))).data.error,'INVALID_REQUEST_SIGNATURE');
  // A valid proof for GET receipts cannot authorize GET jobs.
  assert.equal((await request(port,'GET','/api/v1/jobs',null,auth('GET',url,null))).data.error,'INVALID_REQUEST_SIGNATURE');
  assert.equal(hub.db.prepare('SELECT count(*) n FROM local_receipts').get().n,0);
 }finally{await hub.close();}
});
test('enforces per-route permissions, explicit device and immutable actor attribution',async t=>{
 const hub=createHub(setup(t));
 try{
  const {port}=await hub.listen(),item=body(),url='/api/v1/receipts';
  const readOnly=grant({permissions:['hub.receipts.read']});
  assert.equal((await request(port,'POST',url,item,auth('POST',url,item,{envelope:readOnly}))).data.error,'OFFLINE_PERMISSION_DENIED');
  const forged={...item,deviceId:'device_002'};
  assert.equal((await request(port,'POST',url,forged,auth('POST',url,forged))).data.error,'ACTOR_SCOPE_MISMATCH');
  const forgedActor={...item,createdByUserId:'admin_001'};
  assert.equal((await request(port,'POST',url,forgedActor,auth('POST',url,forgedActor))).data.error,'ACTOR_SCOPE_MISMATCH');
  assert.equal((await request(port,'POST',url,item,auth('POST',url,item))).status,201);
  const otherUser=grant({userId:'cashier_002',grantId:'grant_002'});
  const r=await request(port,'POST',url,item,auth('POST',url,item,{envelope:otherUser}));
  assert.equal(r.status,409);assert.equal(r.data.error,'IDEMPOTENCY_CONFLICT');
  assert.equal(hub.db.prepare('SELECT created_by_user_id FROM local_receipts').get().created_by_user_id,'cashier_001');
 }finally{await hub.close();}
});
test('rejects expired grants, stale requests and last-known revocations',async t=>{
 const hub=createHub(setup(t,options({revocations:revocations({userIds:['cashier_002'],deviceIds:['device_002'],grantIds:['grant_revoked']})})));
 try{
  const {port}=await hub.listen(),url='/api/v1/receipts';
  const expired=grant({expiresAt:baseTime});
  assert.equal((await request(port,'GET',url,null,auth('GET',url,null,{envelope:expired}))).data.error,'OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID');
  for(const changes of [{userId:'cashier_002'},{deviceId:'device_002'},{grantId:'grant_revoked'}]){
   assert.equal((await request(port,'GET',url,null,auth('GET',url,null,{envelope:grant(changes)}))).data.error,'OFFLINE_GRANT_REVOKED');
  }
  assert.equal((await request(port,'GET',url,null,auth('GET',url,null,{timestamp:baseTime-121000}))).data.error,'REQUEST_TIME_OUTSIDE_WINDOW');
 }finally{await hub.close();}
});
test('cannot reuse a lower revocation sequence, old epoch or wrong hub key after restart',async t=>{
 const config=setup(t,options({revocations:revocations({sequence:3})}));const hub=createHub(config);await hub.listen();await hub.close();
 assert.throws(()=>createHub({...config,security:options()}),/REVOCATION_SNAPSHOT_ROLLBACK/);
 assert.throws(()=>createHub({...config,security:options({enrollment:enrollment({epoch:6}),revocations:revocations({epoch:6})})}),/HUB_SECURITY_BINDING_OR_EPOCH_ROLLBACK/);
 assert.throws(()=>createHub({...config,security:options({hubPrivateKey:crypto.generateKeyPairSync('ed25519').privateKey})}),/HUB_ENROLLMENT_MISMATCH/);
 assert.throws(()=>createHub({...config,security:undefined,token:'dev-token-that-must-never-bypass-security'}),/SIGNED_ENROLLMENT_REQUIRED/);
});
test('LAN requires TLS and signed enrollment, and no cross-origin wildcard is allowed',async t=>{
 const config=setup(t,options(),{allowedOrigin:'https://hub.example.test'});
 assert.throws(()=>createHub({...config,host:'0.0.0.0'}),/LAN_REQUIRES_TLS_CERTIFICATE/);
 assert.throws(()=>createHub({...config,host:'0.0.0.0',security:undefined,token:'development-only-token-1234567890',tlsKey:'fake.key',tlsCert:'fake.crt'}),/LAN_REQUIRES_SIGNED_ENROLLMENT/);
 const hub=createHub(config);
 try{
  const {port}=await hub.listen(),url='/api/v1/receipts',headers=auth('GET',url,null);
  assert.equal((await request(port,'GET',url,null,{...headers,origin:'https://other.example.test'})).status,403);
  const ok=await request(port,'GET',url,null,{...headers,origin:'https://hub.example.test'});
  assert.equal(ok.status,200);assert.equal(ok.headers['access-control-allow-origin'],'https://hub.example.test');
 }finally{await hub.close();}
});
test('signed print jobs cannot be claimed as another actor using same idempotency key',async t=>{
 const hub=createHub(setup(t));
 try{
  const {port}=await hub.listen(),url='/api/v1/jobs',item={...binding,kind:'print',idempotencyKey:'print-signed-001',payload:{text:'synthetic'}};
  assert.equal((await request(port,'POST',url,item,auth('POST',url,item))).status,202);
  const otherUser=grant({userId:'cashier_002',grantId:'grant_002'});
  assert.equal((await request(port,'POST',url,item,auth('POST',url,item,{envelope:otherUser}))).status,409);
  assert.equal(hub.db.prepare('SELECT created_by_user_id FROM jobs').get().created_by_user_id,'cashier_001');
 }finally{await hub.close();}
});
test('rejects old clock and expired revocation snapshot instead of extending offline access',async t=>{
 let clock=baseTime;
 const config=setup(t,options({now:()=>clock}));let hub=createHub(config);
 try{
  const {port}=await hub.listen(),url='/api/v1/receipts';
  assert.equal((await request(port,'GET',url,null,auth('GET',url,null))).status,200);
  clock=baseTime-121000;
  assert.equal((await request(port,'GET',url,null,auth('GET',url,null,{timestamp:clock}))).data.error,'HUB_CLOCK_ROLLBACK');
  clock=baseTime+5*HOUR;
  assert.equal((await request(port,'GET',url,null,auth('GET',url,null,{timestamp:clock}))).data.error,'OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID');
 }finally{if(hub)await hub.close();}
});
test('browser-compatible client signs HTTP requests with a non-extractable key',async t=>{
 const {createDeviceIdentity,createLocalHubClient}=await import('./client-proof.mjs');
 const web=await createDeviceIdentity(crypto.webcrypto);
 assert.equal(web.privateKey.extractable,false);
 await assert.rejects(crypto.webcrypto.subtle.exportKey('pkcs8',web.privateKey));
 const publicKey=crypto.createPublicKey({key:Buffer.from(web.publicKeySpki,'base64url'),format:'der',type:'spki'});
 const envelope=grant({},publicKey);
 const hub=createHub(setup(t));
 try{
  const {port}=await hub.listen();
  const client=createLocalHubClient({origin:'http://127.0.0.1:'+port,grant:envelope,privateKey:web.privateKey,
    webCrypto:crypto.webcrypto,now:()=>baseTime,allowLoopbackHttp:true});
  const r=await client.request('POST','/api/v1/receipts',body());
  assert.equal(r.status,201);assert.equal(r.ok,true);
  assert.equal((await client.request('GET','/api/v1/receipts')).data.receipts[0].created_by_user_id,'cashier_001');
 }finally{await hub.close();}
});
test('client refuses insecure LAN or arbitrary route, and does not replay/fallback on network loss',async()=>{
 const {createDeviceIdentity,createLocalHubClient}=await import('./client-proof.mjs');
 const web=await createDeviceIdentity(crypto.webcrypto);
 const publicKey=crypto.createPublicKey({key:Buffer.from(web.publicKeySpki,'base64url'),format:'der',type:'spki'});
 let calls=0;
 const config={grant:grant({},publicKey),privateKey:web.privateKey,webCrypto:crypto.webcrypto,now:()=>baseTime,
  fetchImpl:async()=>{calls++;throw Error('network lost');}};
 assert.throws(()=>createLocalHubClient({...config,origin:'http://192.168.0.10',allowLoopbackHttp:true}),/LOCAL_HUB_ORIGIN_INVALID/);
 const client=createLocalHubClient({...config,origin:'https://hub.example.test'});
 await assert.rejects(client.request('GET','https://other.example.test/'),/LOCAL_HUB_ROUTE_NOT_SUPPORTED/);
 assert.equal(calls,0);
 await assert.rejects(client.request('POST','/api/v1/receipts',body()),/LOCAL_REQUEST_UNCONFIRMED/);
 assert.equal(calls,1);
});
test('already-running developer instance is fenced when a clean database is enrolled',async t=>{
 const config=setup(t),token='dev-only-token-that-is-not-for-lan';
 const legacy=createHub({...config,security:undefined,token});
 let secure;
 try{
  const old=await legacy.listen();
  secure=createHub(config);await secure.listen();
  const r=await request(old.port,'POST','/api/v1/receipts',body(),{authorization:'Bearer '+token});
  assert.equal(r.status,403);assert.equal(r.data.error,'SIGNED_ENROLLMENT_REQUIRED');
  assert.equal(secure.db.prepare('SELECT count(*) n FROM local_receipts').get().n,0);
 }finally{if(secure)await secure.close();await legacy.close();}
});
test('enrollment refuses a database with legacy draft operations rather than relabeling their actor',async t=>{
 const config=setup(t),token='dev-only-token-that-is-not-for-lan';
 const legacy=createHub({...config,security:undefined,token});
 try{
  const {port}=await legacy.listen();
  assert.equal((await request(port,'POST','/api/v1/receipts',body(),{authorization:'Bearer '+token})).status,201);
 }finally{await legacy.close();}
 assert.throws(()=>createHub(config),/LEGACY_DRAFT_DATA_REVIEW_REQUIRED/);
});
test('wrong signed enrollment cannot poison a clean local database identity',async t=>{
 const config=setup(t);
 assert.throws(()=>createHub({...config,branchId:'branch_002'}),/HUB_ENROLLMENT_MISMATCH/);
 assert.equal(fs.existsSync(path.join(config.dataDir,'branch-hub.sqlite')),false);
 const hub=createHub(config);
 try{await hub.listen();assert.equal(hub.db.prepare('SELECT branch_id FROM hub_identity').get().branch_id,'branch_001');}
 finally{await hub.close();}
});
