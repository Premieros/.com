'use strict';
// Prototype request-authority verifier. The trusted central key, local private
// hub key, signed enrollment and signed revocations are supplied by a trusted
// bootstrap, not by HTTP clients. No central issuer or provisioning UI yet.
const crypto=require('node:crypto');
const DAY=86400000;
const MAX_ENVELOPE=65536;
const REQUEST_SKEW=120000;
const permissionsFor=new Map([
 ['GET /api/v1/jobs','hub.jobs.read'],['POST /api/v1/jobs','hub.jobs.write'],
 ['GET /api/v1/receipts','hub.receipts.read'],['POST /api/v1/receipts','hub.receipts.write'],
 ['GET /api/v1/sync/pending','hub.sync.read'],['GET /api/v1/sync/status','hub.sync.read'],
 ['GET /api/v1/integrity','hub.integrity.read'],
]);
const knownPermissions=new Set(permissionsFor.values());
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{3,80}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)
 &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
function decode64(s,maxBytes) {
 if(typeof s!=='string'||!s.length||s.length>Math.ceil(maxBytes*4/3)+2||!/^[A-Za-z0-9_-]+$/.test(s))fail('INVALID_SIGNED_ENCODING');
 const bytes=Buffer.from(s,'base64url');
 if(bytes.length>maxBytes||bytes.toString('base64url')!==s)fail('INVALID_SIGNED_ENCODING');
 return bytes;
}
function centralKey(key){
 try{
  const k=key?.type==='public'?key:crypto.createPublicKey(key);
  if(k.asymmetricKeyType!=='ed25519')fail('INVALID_CENTRAL_KEY');
  return k;
 }catch{fail('INVALID_CENTRAL_KEY');}
}
function verifyEnvelope(envelope,key){
 if(typeof envelope!=='string'||envelope.length>MAX_ENVELOPE)fail('INVALID_SIGNED_ENVELOPE');
 const parts=envelope.split('.');if(parts.length!==2)fail('INVALID_SIGNED_ENVELOPE');
 const bytes=decode64(parts[0],MAX_ENVELOPE),sig=decode64(parts[1],64);
 if(sig.length!==64||!crypto.verify(null,bytes,key,sig))fail('INVALID_CENTRAL_SIGNATURE');
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
 catch{fail('INVALID_SIGNED_JSON');}
}
function checkInterval(claim,now,max){
 if(!integer(claim.issuedAt)||!integer(claim.expiresAt)||claim.expiresAt<=claim.issuedAt||
   claim.expiresAt-claim.issuedAt>max||now<claim.issuedAt||now>=claim.expiresAt)fail('OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID');
}
function hubFingerprint(privateKey){
 try{
  const k=privateKey?.type==='private'?privateKey:crypto.createPrivateKey(privateKey);
  if(k.asymmetricKeyType!=='ed25519')fail('INVALID_HUB_KEY');
  return hash(crypto.createPublicKey(k).export({type:'spki',format:'der'}));
 }catch{fail('INVALID_HUB_KEY');}
}
function deviceKey(value){
 try{
  const k=crypto.createPublicKey({key:decode64(value,512),type:'spki',format:'der'});
  if(k.asymmetricKeyType!=='ec'||k.asymmetricKeyDetails?.namedCurve!=='prime256v1')fail('INVALID_DEVICE_KEY');
  return k;
 }catch{fail('INVALID_DEVICE_KEY');}
}
function uniqueIds(values,max=1024){
 return Array.isArray(values)&&values.length<=max&&values.every(id)&&new Set(values).size===values.length;
}
function requestBytes(envelope,method,url,body,timestamp,nonce){
 return Buffer.from(JSON.stringify(['premier-hub-request-v1',hash(envelope),method,url,hash(body),timestamp,nonce]));
}
function validateHubBootstrap(options,binding){
 if(!options||!binding||!id(binding.organizationId)||!id(binding.branchId))fail('INVALID_HUB_SECURITY_CONFIG');
 const key=centralKey(options.trustedPublicKey);
 const now=options.now||Date.now;
 const clock=()=>{const t=now();if(!integer(t))fail('INVALID_HUB_CLOCK');return t;};
 const enrollment=verifyEnvelope(options.enrollment,key);
 if(!exact(enrollment,['format','type','organizationId','branchId','hubId','epoch','hubKeyFingerprint','issuedAt','expiresAt'])||
    enrollment.format!==1||enrollment.type!=='hub-enrollment'||!id(enrollment.hubId)||!integer(enrollment.epoch)||enrollment.epoch<1||
    enrollment.organizationId!==binding.organizationId||enrollment.branchId!==binding.branchId||
    enrollment.hubKeyFingerprint!==hubFingerprint(options.hubPrivateKey))fail('HUB_ENROLLMENT_MISMATCH');
 checkInterval(enrollment,clock(),7*DAY);
 const snapshot=verifyEnvelope(options.revocations,key);
 if(!exact(snapshot,['format','type','organizationId','branchId','hubId','epoch','sequence','issuedAt','expiresAt','grantIds','deviceIds','userIds'])||
   snapshot.format!==1||snapshot.type!=='hub-revocations'||!integer(snapshot.sequence)||
   snapshot.organizationId!==enrollment.organizationId||snapshot.branchId!==enrollment.branchId||
   snapshot.hubId!==enrollment.hubId||snapshot.epoch!==enrollment.epoch||
   !uniqueIds(snapshot.grantIds)||!uniqueIds(snapshot.deviceIds)||!uniqueIds(snapshot.userIds))fail('INVALID_REVOCATION_SNAPSHOT');
 checkInterval(snapshot,clock(),3*DAY);
 return {key,enrollment,snapshot,clock};
}
function validateFirstLink(value,key,expected,now){
 const a=verifyEnvelope(value,centralKey(key));
 if(!exact(a,['format','type','organizationId','branchId','hubId','epoch','linkId','origin','ownerId','hubKeyFingerprint','issuedAt','expiresAt'])||
  a.format!==1||a.type!=='hub-first-link'||!id(a.organizationId)||!id(a.branchId)||!id(a.hubId)||!id(a.ownerId)||a.epoch!==1||
  a.linkId!==expected.linkId||a.origin!==expected.origin||a.hubKeyFingerprint!==expected.fingerprint)
   fail('HUB_LINK_APPROVAL_SCOPE_MISMATCH');
 checkInterval(a,now,600000);
 return Object.freeze(a);
}
function validateHubSuspension(value,key,enrollment,now){
 const stop=verifyEnvelope(value,centralKey(key));
 if(!exact(stop,['format','type','organizationId','branchId','hubId','epoch','hubKeyFingerprint','suspensionId','issuedAt','reason'])||
  stop.format!==1||stop.type!=='hub-suspension'||stop.reason!=='admin-suspended'||
  !id(stop.suspensionId)||!integer(stop.issuedAt)||!integer(now)||stop.issuedAt>now+REQUEST_SKEW||
  stop.organizationId!==enrollment.organizationId||stop.branchId!==enrollment.branchId||
  stop.hubId!==enrollment.hubId||stop.epoch!==enrollment.epoch||stop.hubKeyFingerprint!==enrollment.hubKeyFingerprint)
   fail('HUB_SUSPENSION_SCOPE_MISMATCH');
 return Object.freeze(stop);
}
function createHubSecurity(db,options,binding){
 const {key,enrollment,snapshot,clock}=validateHubBootstrap(options,binding);
 const {hubId,epoch,hubKeyFingerprint}=enrollment;
 const snapshotHash=hash(options.revocations);
 db.exec(`CREATE TABLE IF NOT EXISTS hub_security_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
   hub_id TEXT NOT NULL, hub_key_fingerprint TEXT NOT NULL, epoch INTEGER NOT NULL, revocation_sequence INTEGER NOT NULL,
   revocation_hash TEXT NOT NULL, clock_high_water INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS hub_request_nonces(epoch INTEGER NOT NULL,device_id TEXT NOT NULL,
   nonce TEXT NOT NULL,received_at INTEGER NOT NULL, PRIMARY KEY(epoch,device_id,nonce));`);
 // Serialize enrollment and revocation advancement so a restart or a second
 // constructor cannot silently roll back the local authority state.
 db.exec('BEGIN IMMEDIATE');
 try{
  const old=db.prepare('SELECT * FROM hub_security_state WHERE singleton=1').get();
  const t=clock();
  if(old){
   if(old.hub_id!==hubId||old.hub_key_fingerprint!==hubKeyFingerprint||epoch<old.epoch)fail('HUB_SECURITY_BINDING_OR_EPOCH_ROLLBACK');
   if(t+REQUEST_SKEW<old.clock_high_water)fail('HUB_CLOCK_ROLLBACK');
   if(epoch===old.epoch&&(snapshot.sequence<old.revocation_sequence||
     (snapshot.sequence===old.revocation_sequence&&snapshotHash!==old.revocation_hash)))fail('REVOCATION_SNAPSHOT_ROLLBACK');
   db.prepare('UPDATE hub_security_state SET epoch=?,revocation_sequence=?,revocation_hash=?,clock_high_water=? WHERE singleton=1')
     .run(epoch,snapshot.sequence,snapshotHash,Math.max(t,old.clock_high_water));
  }else{
   // Must be checked under the enrollment write lock. Never enroll over
   // legacy synthetic operations racing in from a still-open lab process.
   const legacy=db.prepare('SELECT (SELECT count(*) FROM jobs)+(SELECT count(*) FROM local_receipts)+(SELECT count(*) FROM sync_outbox) AS n').get();
   if(legacy.n>0)fail('LEGACY_DRAFT_DATA_REVIEW_REQUIRED');
   db.prepare('INSERT INTO hub_security_state VALUES(1,?,?,?,?,?,?)')
     .run(hubId,hubKeyFingerprint,epoch,snapshot.sequence,snapshotHash,t);
  }
  db.exec('COMMIT');
 }catch(err){db.exec('ROLLBACK');throw err;}
 const authenticatedActors=new WeakMap();
 const deniedGrants=new Set(snapshot.grantIds),deniedDevices=new Set(snapshot.deviceIds),deniedUsers=new Set(snapshot.userIds);
 function authenticate({method,url,headers,body}){
  if(options.isSuspended?.()===true)fail('HUB_CENTRALLY_SUSPENDED');
  const required=permissionsFor.get(method+' '+url);
  if(!required)fail('OFFLINE_ROUTE_NOT_AUTHORIZED');
  const h=headers||{};
  const authorization=h.authorization;
  if(typeof authorization!=='string'||!authorization.startsWith('PremierGrant '))fail('OFFLINE_GRANT_REQUIRED');
  const envelope=authorization.slice('PremierGrant '.length);
  const t=clock();
  checkInterval(enrollment,t,7*DAY);
  checkInterval(snapshot,t,3*DAY);
  const grant=verifyEnvelope(envelope,key);
  if(!exact(grant,['format','type','grantId','organizationId','branchId','hubId','epoch','deviceId','userId','devicePublicKey','permissions','issuedAt','expiresAt'])||
    grant.format!==1||grant.type!=='hub-user-grant'||!id(grant.grantId)||!id(grant.deviceId)||!id(grant.userId)||
    grant.organizationId!==enrollment.organizationId||grant.branchId!==enrollment.branchId||
    grant.hubId!==hubId||grant.epoch!==epoch||
    !Array.isArray(grant.permissions)||grant.permissions.length<1||grant.permissions.length>knownPermissions.size||
    !grant.permissions.every(p=>knownPermissions.has(p))||new Set(grant.permissions).size!==grant.permissions.length)
      fail('OFFLINE_GRANT_SCOPE_MISMATCH');
  checkInterval(grant,t,3*DAY);
  if(grant.issuedAt<enrollment.issuedAt||grant.expiresAt>enrollment.expiresAt)fail('OFFLINE_GRANT_LEASE_MISMATCH');
  if(deniedGrants.has(grant.grantId)||deniedDevices.has(grant.deviceId)||deniedUsers.has(grant.userId))fail('OFFLINE_GRANT_REVOKED');
  if(!grant.permissions.includes(required))fail('OFFLINE_PERMISSION_DENIED');
  const rawTimestamp=h['x-premier-request-time'];
  if(typeof rawTimestamp!=='string'||!/^\d{13}$/.test(rawTimestamp))fail('INVALID_REQUEST_TIME');
  const timestamp=Number(rawTimestamp);
  if(!integer(timestamp)||Math.abs(t-timestamp)>REQUEST_SKEW)fail('REQUEST_TIME_OUTSIDE_WINDOW');
  const nonce=h['x-premier-request-nonce'];
  if(decode64(nonce,16).length!==16)fail('INVALID_REQUEST_NONCE');
  const signature=decode64(h['x-premier-request-signature'],64);
  if(signature.length!==64||!Buffer.isBuffer(body)||
    !crypto.verify('sha256',requestBytes(envelope,method,url,body,timestamp,nonce),
      {key:deviceKey(grant.devicePublicKey),dsaEncoding:'ieee-p1363'},signature))fail('INVALID_REQUEST_SIGNATURE');
  // A request proof is one-use even across process restart. A business retry
  // must use a new nonce and the original business idempotency key.
  db.exec('BEGIN IMMEDIATE');
  try{
   const current=db.prepare('SELECT * FROM hub_security_state WHERE singleton=1').get();
   if(!current||current.epoch!==epoch||current.revocation_sequence!==snapshot.sequence||current.revocation_hash!==snapshotHash)
     fail('HUB_SECURITY_STATE_CHANGED');
   if(t+REQUEST_SKEW<current.clock_high_water)fail('HUB_CLOCK_ROLLBACK');
   const inserted=db.prepare('INSERT OR IGNORE INTO hub_request_nonces VALUES(?,?,?,?)').run(epoch,grant.deviceId,nonce,t);
   if(inserted.changes!==1)fail('REQUEST_PROOF_REPLAY');
   db.prepare('UPDATE hub_security_state SET clock_high_water=? WHERE singleton=1').run(Math.max(t,current.clock_high_water));
   db.exec('COMMIT');
  }catch(err){db.exec('ROLLBACK');throw err;}
  const actor=Object.freeze({organizationId:grant.organizationId,branchId:grant.branchId,deviceId:grant.deviceId,userId:grant.userId,grantId:grant.grantId});
  authenticatedActors.set(actor,grant);
  return actor;
 }
 // Call inside the same IMMEDIATE transaction as any write. A newer epoch or
 // revocation snapshot installed by another process must fence the old actor.
 function assertCurrent(actor){
  if(options.isSuspended?.()===true)fail('HUB_CENTRALLY_SUSPENDED');
  const grant=authenticatedActors.get(actor);if(!grant)fail('OFFLINE_GRANT_REQUIRED');
  const t=clock();checkInterval(enrollment,t,7*DAY);checkInterval(snapshot,t,3*DAY);checkInterval(grant,t,3*DAY);
  const current=db.prepare('SELECT * FROM hub_security_state WHERE singleton=1').get();
  if(!current||current.epoch!==epoch||current.revocation_sequence!==snapshot.sequence||current.revocation_hash!==snapshotHash)
   fail('HUB_SECURITY_STATE_CHANGED');
  if(t+REQUEST_SKEW<current.clock_high_water)fail('HUB_CLOCK_ROLLBACK');
 }
 return Object.freeze({authenticate,assertCurrent});
}
module.exports={createHubSecurity,validateHubBootstrap,validateHubSuspension,validateFirstLink,requestBytes};
