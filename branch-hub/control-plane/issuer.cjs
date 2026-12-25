'use strict';
// Isolated control-plane prototype. NEVER package the signing key or this
// registry with a branch. A production transactional registry and a protected
// online authorization adapter are required before issuing live credentials.
const crypto = require('node:crypto');
const {sqliteRegistry,postgresRegistry}=require('./registry.cjs');
const {verifyMaintenance}=require('../maintenance-proof.cjs');
const {verifyLink,codeValid,hash}=require('../link-proof.cjs');

const HOUR = 3600000;
const CHALLENGE_MS = 120000;
const PAIRING_MS = 15 * 60000;
const HUB_LEASE = 24 * HOUR;
const GRANT_LEASE = 8 * HOUR;
const SNAPSHOT_LEASE = 8 * HOUR;
const permissions = new Set(['hub.jobs.read','hub.jobs.write','hub.receipts.read',
  'hub.receipts.write','hub.sync.read','hub.integrity.read']);
const fail = code => { throw Error(code); };
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(value);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const randomId = () => crypto.randomUUID();
const exact = (obj, fields) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === fields.length && fields.every(field => Object.hasOwn(obj, field));

function bytes(value, max) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > max * 2)
    fail('INVALID_ENROLLMENT_ENCODING');
  const result = Buffer.from(value, 'base64url');
  if (result.length > max || result.toString('base64url') !== value) fail('INVALID_ENROLLMENT_ENCODING');
  return result;
}
function publicKey(encoded, kind) {
  try {
    const raw = bytes(encoded, 256);
    const key = crypto.createPublicKey({key:raw,type:'spki',format:'der'});
    if (key.export({type:'spki',format:'der'}).compare(raw) !== 0 ||
      (kind === 'hub' ? key.asymmetricKeyType !== 'ed25519' :
        key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1'))
      fail('INVALID_ENROLLMENT_PUBLIC_KEY');
    return key;
  } catch { fail('INVALID_ENROLLMENT_PUBLIC_KEY'); }
}
function envelope(claim, key) {
  const data = Buffer.from(JSON.stringify(claim));
  return data.toString('base64url') + '.' + crypto.sign(null,data,key).toString('base64url');
}
function challengeBytes(c) {
  return Buffer.from(JSON.stringify(['premier-central-enrollment-v1',c.kind,c.id,
    c.organizationId,c.branchId,c.userId,c.publicKey,c.expiresAt]));
}
function toChallenge(row) {
  return { kind:row.kind,id:row.id,organizationId:row.org_id,branchId:row.branch_id,
    userId:row.user_id,publicKey:row.public_key,expiresAt:row.expires_at };
}
function scope(h) {
  return {organizationId:h.org_id,branchId:h.branch_id,hubId:h.hub_id,epoch:h.epoch};
}

function signingIdentity(signingKey,authorizeOnline){
  if(typeof authorizeOnline!=='function')fail('PILOT_ISSUER_CONFIG_REQUIRED');
  let key;
  try {
    key=signingKey?.type==='private'?signingKey:crypto.createPrivateKey(signingKey);
    if(key.asymmetricKeyType!=='ed25519') fail('INVALID_ISSUER_KEY');
  }catch{fail('INVALID_ISSUER_KEY');}
  return {key,keyFingerprint:digest(crypto.createPublicKey(key).export({type:'spki',format:'der'}))};
}
function createPilotIssuer({registryPath,signingKey,authorizeOnline,authorizeRegisteredHub,now=Date.now}={}){
  if(typeof registryPath!=='string'||!registryPath)fail('PILOT_ISSUER_CONFIG_REQUIRED');
  const identity=signingIdentity(signingKey,authorizeOnline);
  return createIssuer(sqliteRegistry(registryPath,identity.keyFingerprint),identity,authorizeOnline,now,authorizeRegisteredHub);
}
async function createPostgresPilotIssuer({pool,signingKey,authorizeOnline,authorizeRegisteredHub,now=Date.now}={}){
  const identity=signingIdentity(signingKey,authorizeOnline);
  const registry=postgresRegistry(pool);
  // Schema and login are provisioned separately by an authorized operator.
  // Concurrent initializers agree on one key fingerprint, never overwrite it.
  await registry.transaction(async db=>{
    await db.run('INSERT INTO issuer_state(singleton,key_fingerprint,clock_ms) VALUES(1,?,0) ON CONFLICT(singleton) DO NOTHING',identity.keyFingerprint);
    const state=await db.lockState();
    if(!state||state.key_fingerprint!==identity.keyFingerprint)fail('ISSUER_KEY_CHANGE_REQUIRES_REVIEW');
  });
  return createIssuer(registry,identity,authorizeOnline,now,authorizeRegisteredHub);
}
function createIssuer(registry,{key,keyFingerprint},authorizeOnline,now,authorizeRegisteredHub){
  function transaction(fn){
    return registry.transaction(async db=>{
      // Serialize the pilot's issuance critical section across all connections,
      // including first registration when there is no branch row to lock yet.
      const state=await db.lockState(),t=now();
      if(!state||!Number.isSafeInteger(t)||t<state.clock_ms)fail('ISSUER_CLOCK_ROLLBACK');
      if(state.key_fingerprint!==keyFingerprint)fail('ISSUER_KEY_CHANGE_REQUIRES_REVIEW');
      await db.run('UPDATE issuer_state SET clock_ms=? WHERE singleton=1',t);
      return fn(t,db);
    });
  }
  // Callback MUST verify an online session and branch membership explicitly;
  // neither actor, permission nor pilot status may be sourced from client JSON.
  async function actor(session, branchId, management) {
    if(!validId(branchId)) fail('INVALID_BRANCH_SCOPE');
    const a=await authorizeOnline(session,branchId);
    if(!a||a.pilotEnabled!==true||a.branchId!==branchId||!validId(a.organizationId)||
      !validId(a.userId)||(management && a.canManage!==true)||
      !Array.isArray(a.permissions)||a.permissions.some(p=>!permissions.has(p))||
      new Set(a.permissions).size!==a.permissions.length) fail('PILOT_ACCESS_DENIED');
    return Object.freeze({...a,permissions:Object.freeze([...a.permissions])});
  }
  async function hubFor(db,a) {
    const h=await db.get('SELECT * FROM hubs WHERE branch_id=?',a.branchId);
    if(!h||h.org_id!==a.organizationId) fail('HUB_NOT_REGISTERED');
    return h;
  }
  async function audit(db,a,action,target,t) {
    await db.run('INSERT INTO audit(branch_id,user_id,action,target_id,at_ms) VALUES(?,?,?,?,?)',a.branchId,a.userId,action,target,t);
  }
  async function suspensionFor(db,h){return db.get('SELECT * FROM hub_suspensions WHERE branch_id=?',h.branch_id);}
  async function requireActiveHub(db,h){if(await suspensionFor(db,h))fail('HUB_CENTRALLY_SUSPENDED');}
  function suspensionEnvelope(h,stop){
    return envelope({format:1,type:'hub-suspension',...scope(h),hubKeyFingerprint:h.fingerprint,
      suspensionId:stop.suspension_id,issuedAt:stop.at_ms,reason:'admin-suspended'},key);
  }
  async function snapshot(db,h,t) {
    await requireActiveHub(db,h);
    if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
    const deviceIds=(await db.all('SELECT device_id FROM devices WHERE branch_id=? AND revoked=1 ORDER BY device_id',h.branch_id)).map(row=>row.device_id);
    const userIds=(await db.all('SELECT user_id FROM blocked_users WHERE branch_id=? ORDER BY user_id',h.branch_id)).map(row=>row.user_id);
    // The verifier accepts at most 1024 IDs and 64 KiB of encoded claims.
    if(deviceIds.length>256||userIds.length>256) fail('REVOCATION_CAPACITY_REQUIRES_REVIEW');
    const sequence=h.snapshot_sequence+1;
    if(!Number.isSafeInteger(sequence)) fail('SNAPSHOT_SEQUENCE_EXHAUSTED');
    await db.run('UPDATE hubs SET snapshot_sequence=? WHERE branch_id=?',sequence,h.branch_id);
    return envelope({format:1,type:'hub-revocations',...scope(h),sequence,issuedAt:t,
      expiresAt:Math.min(t+SNAPSHOT_LEASE,h.expires_at),grantIds:[],deviceIds,userIds},key);
  }
  function enrollment(h) {
    return envelope({format:1,type:'hub-enrollment',...scope(h),hubKeyFingerprint:h.fingerprint,
      issuedAt:h.issued_at,expiresAt:h.expires_at},key);
  }

  // An approval is attached to the exact org, branch, user and public key
  // proven by a fresh challenge. Never sign credentials during manager approval.
  async function pairingGate(db,a,c,pub,t) {
    const fingerprint=digest(pub.export({type:'spki',format:'der'}));
    const matching=[a.branchId,a.organizationId,a.userId,c.kind,fingerprint,c.publicKey];
    const used=await db.get(`SELECT p.request_id FROM pairing_requests p JOIN pairing_decisions d ON d.request_id=p.request_id
      JOIN pairing_consumptions x ON x.request_id=p.request_id WHERE p.branch_id=? AND p.org_id=? AND p.user_id=?
      AND p.kind=? AND p.fingerprint=? AND p.public_key=? AND d.decision='approve' LIMIT 1`,...matching);
    if(used)return null;
    const pending=await db.get(`SELECT p.request_id,p.expires_at,d.decision FROM pairing_requests p
      LEFT JOIN pairing_decisions d ON d.request_id=p.request_id WHERE p.branch_id=? AND p.org_id=? AND p.user_id=?
      AND p.kind=? AND p.fingerprint=? AND p.public_key=? AND p.expires_at>? ORDER BY p.requested_at DESC,p.request_id DESC LIMIT 1`,...matching,t);
    if(pending){
      if(pending.decision==='deny')fail('PAIRING_DENIED');
      if(pending.decision==='approve'){
        // Same transaction as binding, signed grant, and audit. A failure
        // rolls back consumption; no successful response escapes before COMMIT.
        await db.run('INSERT INTO pairing_consumptions(request_id,consumed_at) VALUES(?,?)',pending.request_id,t);
        return null;
      }
      return {pending:true,requestId:pending.request_id,fingerprint,expiresAt:pending.expires_at};
    }
    if((await db.get('SELECT count(*) n FROM pairing_requests WHERE branch_id=? AND org_id=? AND expires_at>?',a.branchId,a.organizationId,t)).n>=100)
      fail('PAIRING_CAPACITY_REQUIRES_REVIEW');
    const requestId=randomId(),expiresAt=t+PAIRING_MS;
    await db.run('INSERT INTO pairing_requests(request_id,kind,org_id,branch_id,user_id,public_key,fingerprint,requested_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)',
      requestId,c.kind,a.organizationId,a.branchId,a.userId,c.publicKey,fingerprint,t,expiresAt);
    return {pending:true,requestId,fingerprint,expiresAt};
  }
  async function listPairings(session,branchId){
    const a=await actor(session,branchId,true);
    return transaction(async(t,db)=>{
      const rows=await db.all(`SELECT p.request_id,p.kind,p.user_id,p.fingerprint,p.requested_at,p.expires_at,
        d.decision,d.decided_by,x.consumed_at FROM pairing_requests p LEFT JOIN pairing_decisions d ON d.request_id=p.request_id
        LEFT JOIN pairing_consumptions x ON x.request_id=p.request_id
        WHERE p.branch_id=? AND p.org_id=? AND p.expires_at>? AND x.request_id IS NULL
        ORDER BY p.requested_at DESC,p.request_id DESC LIMIT 100`,a.branchId,a.organizationId,t);
      return rows.map(r=>({requestId:r.request_id,kind:r.kind,userId:r.user_id,fingerprint:r.fingerprint,
        requestedAt:r.requested_at,expiresAt:r.expires_at,state:r.decision==='approve'?'approved':r.decision==='deny'?'denied':'pending',
        decidedBy:r.decided_by??null}));
    });
  }
  async function decidePairing(session,input){
    if(!exact(input,['branchId','requestId','fingerprint','decision'])||!validId(input.requestId)||
      typeof input.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(input.fingerprint)||!['approve','deny'].includes(input.decision))
      fail('INVALID_PAIRING_DECISION');
    const a=await actor(session,input.branchId,true);
    return transaction(async(t,db)=>{
      const p=await db.get('SELECT * FROM pairing_requests WHERE request_id=? AND branch_id=? AND org_id=?',input.requestId,a.branchId,a.organizationId);
      if(!p||p.expires_at<=t||p.fingerprint!==input.fingerprint)fail('PAIRING_UNKNOWN_EXPIRED_OR_MISMATCH');
      if(await db.get('SELECT 1 FROM pairing_decisions WHERE request_id=?',p.request_id))fail('PAIRING_ALREADY_DECIDED');
      if(input.decision==='approve'){
        if(p.kind==='hub'){
          const h=await db.get('SELECT * FROM hubs WHERE branch_id=?',a.branchId);
          if(h)await requireActiveHub(db,h);
          if(h&&(h.org_id!==a.organizationId||h.fingerprint!==p.fingerprint))fail('HUB_REPLACEMENT_REQUIRES_REVIEW');
          if(await db.get('SELECT 1 FROM hubs WHERE fingerprint=? AND branch_id<>?',p.fingerprint,a.branchId))fail('HUB_KEY_ALREADY_BOUND');
        }else{
          const h=await hubFor(db,a);
          await requireActiveHub(db,h);
          if(t>=h.expires_at)fail('HUB_LEASE_EXPIRED');
          if(await db.get('SELECT 1 FROM blocked_users WHERE branch_id=? AND user_id=?',a.branchId,p.user_id))fail('PILOT_ACCESS_DENIED');
          const d=await db.get('SELECT * FROM devices WHERE public_key=?',p.public_key);
          if(d&&(d.branch_id!==a.branchId||d.user_id!==p.user_id||d.revoked))fail('DEVICE_KEY_ALREADY_BOUND_OR_REVOKED');
        }
      }
      await db.run('INSERT INTO pairing_decisions(request_id,decision,decided_by,decided_at) VALUES(?,?,?,?)',p.request_id,input.decision,a.userId,t);
      return {requestId:p.request_id,state:input.decision==='approve'?'approved':'denied'};
    });
  }

  async function begin(session,input) {
    if(!exact(input,['kind','branchId','publicKey'])||!['hub','device'].includes(input.kind)) fail('INVALID_ENROLLMENT_REQUEST');
    publicKey(input.publicKey,input.kind);
    const a=await actor(session,input.branchId,input.kind==='hub');
    return transaction(async(t,db)=>{
      const registered=await db.get('SELECT * FROM hubs WHERE branch_id=?',a.branchId);
      if(registered){if(registered.org_id!==a.organizationId)fail('HUB_NOT_REGISTERED');await requireActiveHub(db,registered);}
      if(input.kind==='device') {
        const h=await hubFor(db,a);
        if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
        if(!a.permissions.length) fail('PILOT_ACCESS_DENIED');
      }
      await db.run('DELETE FROM challenges WHERE expires_at<=?',t);
      // Bound pending challenges for each user/branch without trusting a client rate limiter.
      if((await db.get('SELECT count(*) n FROM challenges WHERE user_id=? AND branch_id=?',a.userId,a.branchId)).n>=10) fail('TOO_MANY_PENDING_CHALLENGES');
      const c={kind:input.kind,id:randomId(),organizationId:a.organizationId,branchId:a.branchId,
        userId:a.userId,publicKey:input.publicKey,expiresAt:t+CHALLENGE_MS};
      await db.run('INSERT INTO challenges VALUES(?,?,?,?,?,?,?)',c.id,c.kind,c.organizationId,c.branchId,c.userId,c.publicKey,c.expiresAt);
      return c;
    });
  }
  async function complete(session,input) {
    if(!exact(input,['challengeId','proof'])||!validId(input.challengeId)) fail('INVALID_ENROLLMENT_REQUEST');
    const lookup=await transaction((t,db)=>db.get('SELECT * FROM challenges WHERE id=?',input.challengeId));
    if(!lookup) fail('ENROLLMENT_CHALLENGE_UNKNOWN');
    // Re-read current online authority after proof creation, not just at begin.
    const a=await actor(session,lookup.branch_id,lookup.kind==='hub');
    return transaction(async(t,db)=>{
      const row=await db.get('SELECT * FROM challenges WHERE id=?',input.challengeId);
      if(!row||row.expires_at<=t) fail('ENROLLMENT_CHALLENGE_EXPIRED_OR_USED');
      if(row.user_id!==a.userId||row.org_id!==a.organizationId||row.branch_id!==a.branchId)
        fail('ENROLLMENT_ACTOR_MISMATCH');
      const c=toChallenge(row), pub=publicKey(c.publicKey,c.kind), sig=bytes(input.proof,64);
      if(sig.length!==64||!crypto.verify(c.kind==='hub'?null:'sha256',challengeBytes(c),
        c.kind==='hub'?pub:{key:pub,dsaEncoding:'ieee-p1363'},sig)) fail('ENROLLMENT_PROOF_INVALID');
      await db.run('DELETE FROM challenges WHERE id=?',c.id);
      if(c.kind==='hub') {
        const fingerprint=digest(pub.export({type:'spki',format:'der'}));
        let h=await db.get('SELECT * FROM hubs WHERE branch_id=?',a.branchId);
        if(h && (h.org_id!==a.organizationId||h.fingerprint!==fingerprint)) fail('HUB_REPLACEMENT_REQUIRES_REVIEW');
        if(h)await requireActiveHub(db,h);
        if(!h&&await db.get('SELECT 1 FROM hubs WHERE fingerprint=?',fingerprint))fail('HUB_KEY_ALREADY_BOUND');
        const waiting=await pairingGate(db,a,c,pub,t);
        if(waiting)return waiting;
        if(!h) {
          await db.run('INSERT INTO hubs(branch_id,org_id,hub_id,fingerprint,epoch,issued_at,expires_at,registered_by) VALUES(?,?,?,?,1,?,?,?)',a.branchId,a.organizationId,randomId(),fingerprint,t,t+HUB_LEASE,a.userId);
        } else {
          // Never overlap two keys or overwrite branch identity. Renewal rolls the
          // lease forward. Existing grants need reissue when the new enrollment
          // has a later issued_at; old offline authority expires independently.
          await db.run('UPDATE hubs SET issued_at=?,expires_at=? WHERE branch_id=?',t,t+HUB_LEASE,a.branchId);
        }
        const action=h?'hub-renewed':'hub-registered';
        h=await hubFor(db,a);
        await audit(db,a,action,h.hub_id,t);
        return {hubId:h.hub_id,epoch:h.epoch,enrollment:enrollment(h),revocations:await snapshot(db,h,t)};
      }
      const h=await hubFor(db,a);
      await requireActiveHub(db,h);
      if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
      if(!a.permissions.length||await db.get('SELECT 1 FROM blocked_users WHERE branch_id=? AND user_id=?',a.branchId,a.userId)) fail('PILOT_ACCESS_DENIED');
      let d=await db.get('SELECT * FROM devices WHERE public_key=?',c.publicKey);
      if(d&&(d.branch_id!==a.branchId||d.user_id!==a.userId||d.revoked)) fail('DEVICE_KEY_ALREADY_BOUND_OR_REVOKED');
      const waiting=await pairingGate(db,a,c,pub,t);
      if(waiting)return waiting;
      if(!d) {
        if((await db.get('SELECT count(*) n FROM devices WHERE branch_id=?',a.branchId)).n>=256)
          fail('DEVICE_CAPACITY_REQUIRES_REVIEW');
        const deviceId=randomId();
        await db.run('INSERT INTO devices(device_id,branch_id,user_id,public_key) VALUES(?,?,?,?)',deviceId,a.branchId,a.userId,c.publicKey);
        d=await db.get('SELECT * FROM devices WHERE device_id=?',deviceId);
      }
      const grantId=randomId(), expiresAt=Math.min(t+GRANT_LEASE,h.expires_at);
      const grant=envelope({format:1,type:'hub-user-grant',...scope(h),grantId,deviceId:d.device_id,userId:a.userId,
        devicePublicKey:d.public_key,permissions:a.permissions,issuedAt:t,expiresAt},key);
      await audit(db,a,'device-grant-issued',d.device_id,t);
      return {deviceId:d.device_id,grantId,expiresAt,grant};
    });
  }
  // No stored manager session, bearer token or client-supplied permissions.
  // This additional path is disabled unless a trusted host explicitly wires
  // a current, independent branch/owner authorization decision.
  async function maintenance(input) {
    const fingerprint=verifyMaintenance(input,now());
    return transaction(async(t,db)=>{
      verifyMaintenance(input,t);
      let h=await db.get('SELECT * FROM hubs WHERE branch_id=?',input.branchId);
      if(!h||h.org_id!==input.organizationId||h.hub_id!==input.hubId||h.epoch!==input.epoch||h.fingerprint!==fingerprint)
        fail('HUB_MAINTENANCE_DENIED');
      if(input.operation==='ack-stop'){
        const stop=await suspensionFor(db,h);
        if(!stop||stop.suspension_id!==input.suspensionId)fail('HUB_MAINTENANCE_DENIED');
        if(await db.get('SELECT 1 FROM hub_suspension_ack_nonces WHERE branch_id=? AND nonce=?',h.branch_id,input.nonce))fail('HUB_MAINTENANCE_REPLAY');
        if((await db.get('SELECT count(*) n FROM hub_suspension_ack_nonces WHERE branch_id=? AND at_ms>?',h.branch_id,t-3000)).n>=1)fail('HUB_MAINTENANCE_RATE_LIMIT');
        await db.run('INSERT INTO hub_suspension_ack_nonces(branch_id,nonce,at_ms) VALUES(?,?,?)',h.branch_id,input.nonce,t);
        if(!await db.get('SELECT 1 FROM hub_suspension_receipts WHERE branch_id=?',h.branch_id)){
          await db.run('INSERT INTO hub_suspension_receipts(branch_id,suspension_id,at_ms) VALUES(?,?,?)',h.branch_id,stop.suspension_id,t);
          await audit(db,{branchId:h.branch_id,userId:h.registered_by},'hub-suspension-received',h.hub_id,t);
        }
        return {acknowledged:true,suspensionId:stop.suspension_id};
      }
      if(await db.get('SELECT 1 FROM hub_maintenance_requests WHERE branch_id=? AND nonce=?',h.branch_id,input.nonce))
        fail('HUB_MAINTENANCE_REPLAY');
      if((await db.get('SELECT count(*) n FROM hub_maintenance_requests WHERE branch_id=? AND at_ms>?',h.branch_id,t-30000)).n>=1)
        fail('HUB_MAINTENANCE_RATE_LIMIT');
      const stopped=await suspensionFor(db,h);
      if(stopped){
        // The registered device has proved possession. An explicit terminal
        // stop must be deliverable even when current owner authority is gone
        // or the independent ERP authority bridge is unavailable.
        await db.run('INSERT INTO hub_maintenance_requests(branch_id,nonce,operation,at_ms) VALUES(?,?,?,?)',h.branch_id,input.nonce,input.operation,t);
        return {suspension:suspensionEnvelope(h,stopped)};
      }
      if(typeof authorizeRegisteredHub!=='function')fail('HUB_MAINTENANCE_DISABLED');
      // Registration tests prove the original manager approval was consumed.
      // Recheck live authority on every maintenance operation; never infer it
      // from possessing the key alone. Host must reject inactive branch,
      // revoked owner, disabled pilot or missing explicit management rights.
      const scope=Object.freeze({organizationId:h.org_id,branchId:h.branch_id,hubId:h.hub_id,
        userId:h.registered_by,fingerprint:h.fingerprint,epoch:h.epoch,operation:input.operation});
      let timer;
      try{
        const controller=new AbortController();
        const result=await Promise.race([
          Promise.resolve().then(()=>authorizeRegisteredHub(scope,controller.signal)),
          new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('HUB_MAINTENANCE_AUTHORITY_UNAVAILABLE'));},3000);})
        ]);
        if(result!==true)fail('HUB_MAINTENANCE_DENIED');
      }catch(e){
        if(e?.message==='HUB_MAINTENANCE_DENIED')throw e;
        fail('HUB_MAINTENANCE_AUTHORITY_UNAVAILABLE');
      }finally{clearTimeout(timer);}
      // Time after the policy lookup must still be a valid proof window.
      const current=now();
      if(!Number.isSafeInteger(current)||current<t)fail('ISSUER_CLOCK_ROLLBACK');
      verifyMaintenance(input,current);
      const renewed=input.operation==='renew'&&h.expires_at-current<=HOUR;
      if(renewed){
        // No early lease churn. If a previous renewal committed but its
        // response was lost, return the current enrollment rather than
        // renewing again or stranding the offline hub.
        await db.run('UPDATE hubs SET issued_at=?,expires_at=? WHERE branch_id=?',current,current+HUB_LEASE,h.branch_id);
        h=await db.get('SELECT * FROM hubs WHERE branch_id=?',h.branch_id);
      }
      await db.run('INSERT INTO hub_maintenance_requests(branch_id,nonce,operation,at_ms) VALUES(?,?,?,?)',h.branch_id,input.nonce,input.operation,current);
      await db.run('UPDATE issuer_state SET clock_ms=? WHERE singleton=1',current);
      await audit(db,{branchId:h.branch_id,userId:h.registered_by},renewed?'hub-renewed':'hub-refreshed',h.hub_id,current);
      const revocations=await snapshot(db,h,current);
      return {hubId:h.hub_id,epoch:h.epoch,enrollment:enrollment(h),revocations};
    });
  }
  // Provisional key proves possession before a manager selects a branch.
  // The opaque code is stored only as a hash; it cannot grant access by itself.
  async function linkDevice(input){
    const validated=verifyLink(input,now());
    return transaction(async(t,db)=>{
      verifyLink(input,t);
      const r=await db.get('SELECT * FROM hub_link_requests WHERE link_id=?',validated.id);
      if(input.operation==='begin'){
        if(r)fail('HUB_LINK_ALREADY_STARTED');
        if((await db.get('SELECT count(*) n FROM hub_link_requests WHERE expires_at>?',t)).n>=256||
           await db.get('SELECT 1 FROM hub_link_requests WHERE fingerprint=? AND expires_at>?',validated.fingerprint,t))
          fail('HUB_LINK_CAPACITY_OR_KEY_PENDING');
        await db.run('INSERT INTO hub_link_requests(link_id,origin,public_key,fingerprint,requested_at,expires_at) VALUES(?,?,?,?,?,?)',
          validated.id,input.origin,input.publicKey,validated.fingerprint,t,t+600000);
        return {state:'pending',expiresAt:t+600000};
      }
      if(!r||r.expires_at<=t||r.origin!==input.origin||r.public_key!==input.publicKey||r.fingerprint!==validated.fingerprint)fail('HUB_LINK_UNKNOWN_OR_EXPIRED');
      if(await db.get('SELECT 1 FROM hub_link_polls WHERE link_id=? AND nonce=?',r.link_id,input.nonce))fail('HUB_LINK_REPLAY');
      if((await db.get('SELECT count(*) n FROM hub_link_polls WHERE link_id=? AND at_ms>?',r.link_id,t-3000)).n>=1)fail('HUB_LINK_RATE_LIMIT');
      await db.run('INSERT INTO hub_link_polls(link_id,nonce,at_ms) VALUES(?,?,?)',r.link_id,input.nonce,t);
      const approval=await db.get('SELECT * FROM hub_link_approvals WHERE link_id=?',r.link_id);
      if(!approval)return {state:'pending',expiresAt:r.expires_at};
      const h=await db.get('SELECT * FROM hubs WHERE branch_id=?',approval.branch_id);
      if(!h||await suspensionFor(db,h))return {state:'stopped'};
      // Read-only retrieval of the exact committed result. Never create an
      // additional enrollment or lease on retry of a lost HTTP response.
      return JSON.parse(approval.result_json);
    });
  }
  async function inspectLink(session,input){
    if(!exact(input,['branchId','code','origin'])||!codeValid(input.code))fail('INVALID_HUB_LINK_REQUEST');
    const a=await actor(session,input.branchId,true);
    return transaction(async(t,db)=>{
      const r=await db.get('SELECT * FROM hub_link_requests WHERE link_id=?',hash(input.code));
      if(!r||r.origin!==input.origin||r.expires_at<=t)fail('HUB_LINK_UNKNOWN_OR_EXPIRED');
      if(await db.get('SELECT 1 FROM hub_link_approvals WHERE link_id=?',r.link_id))fail('HUB_LINK_ALREADY_USED');
      if(await db.get('SELECT 1 FROM hubs WHERE branch_id=? OR fingerprint=?',a.branchId,r.fingerprint))fail('HUB_REPLACEMENT_REQUIRES_REVIEW');
      return {fingerprint:r.fingerprint,expiresAt:r.expires_at,branchId:a.branchId,organizationId:a.organizationId};
    });
  }
  async function approveLink(session,input){
    if(!exact(input,['branchId','code','origin','fingerprint'])||!codeValid(input.code)||
       typeof input.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(input.fingerprint))fail('INVALID_HUB_LINK_REQUEST');
    const a=await actor(session,input.branchId,true);
    return transaction(async(t,db)=>{
      const r=await db.get('SELECT * FROM hub_link_requests WHERE link_id=?',hash(input.code));
      if(!r||r.origin!==input.origin||r.expires_at<=t||r.fingerprint!==input.fingerprint)fail('HUB_LINK_UNKNOWN_OR_EXPIRED');
      if(await db.get('SELECT 1 FROM hub_link_approvals WHERE link_id=?',r.link_id))fail('HUB_LINK_ALREADY_USED');
      if(await db.get('SELECT 1 FROM hubs WHERE branch_id=? OR fingerprint=?',a.branchId,r.fingerprint))fail('HUB_REPLACEMENT_REQUIRES_REVIEW');
      const hubId=randomId();
      await db.run('INSERT INTO hubs(branch_id,org_id,hub_id,fingerprint,epoch,issued_at,expires_at,registered_by) VALUES(?,?,?,?,1,?,?,?)',
        a.branchId,a.organizationId,hubId,r.fingerprint,t,t+HUB_LEASE,a.userId);
      const h=await hubFor(db,a);
      const approval=envelope({format:1,type:'hub-first-link',...scope(h),linkId:r.link_id,origin:r.origin,
        ownerId:a.userId,hubKeyFingerprint:r.fingerprint,issuedAt:t,expiresAt:r.expires_at},key);
      const result={state:'approved',centralPublicKey:crypto.createPublicKey(key).export({type:'spki',format:'der'}).toString('base64url'),
        approval,hubId,epoch:h.epoch,enrollment:enrollment(h),revocations:await snapshot(db,h,t)};
      await db.run('INSERT INTO hub_link_approvals(link_id,branch_id,owner_id,approved_at,result_json) VALUES(?,?,?,?,?)',
        r.link_id,a.branchId,a.userId,t,JSON.stringify(result));
      await audit(db,a,'hub-registered',h.hub_id,t);
      // Browser only gets decision status, never the bootstrap envelopes.
      return {approved:true,hubId,deliveryPending:true};
    });
  }
  async function status(session,branchId) {
    const a=await actor(session,branchId,true);
    return transaction(async(t,db)=>{
      const h=await db.get('SELECT * FROM hubs WHERE branch_id=?',a.branchId);
      if(!h) return {registered:false};
      if(h.org_id!==a.organizationId) fail('HUB_NOT_REGISTERED');
      const stopped=await suspensionFor(db,h);
      const receipt=stopped?await db.get('SELECT * FROM hub_suspension_receipts WHERE branch_id=?',h.branch_id):null;
      return {suspensionReceived:!!receipt,suspensionReceivedAt:receipt?.at_ms??null,registered:true,hubId:h.hub_id,epoch:h.epoch,expiresAt:h.expires_at,suspended:!!stopped,suspendedAt:stopped?.at_ms??null,
        leaseExpired:t>=h.expires_at,registeredBy:h.registered_by,
        devices:await db.all('SELECT device_id AS "deviceId",user_id AS "userId",revoked FROM devices WHERE branch_id=? ORDER BY device_id',a.branchId)};
    });
  }
  async function refreshRevocations(session,branchId) {
    const a=await actor(session,branchId,true);
    return transaction(async(t,db)=>snapshot(db,await hubFor(db,a),t));
  }
  async function revoke(session,input) {
    if(!exact(input,['branchId','kind','targetId'])||!['device','user','hub'].includes(input.kind)||!validId(input.targetId))
      fail('INVALID_REVOCATION_REQUEST');
    const a=await actor(session,input.branchId,true);
    return transaction(async(t,db)=>{
      const h=await hubFor(db,a);
      if(input.kind==='hub'){
        if(input.targetId!==h.hub_id)fail('HUB_NOT_REGISTERED');
        let stopped=await suspensionFor(db,h);
        if(!stopped){
          const suspensionId=randomId();
          await db.run('INSERT INTO hub_suspensions(branch_id,suspension_id,decided_by,at_ms) VALUES(?,?,?,?)',h.branch_id,suspensionId,a.userId,t);
          await audit(db,a,'hub-suspended',h.hub_id,t);
          stopped=await suspensionFor(db,h);
        }
        return {revoked:true,suspended:true,deliveryPending:!await db.get('SELECT 1 FROM hub_suspension_receipts WHERE branch_id=?',h.branch_id)};
      }
      if(input.kind==='device') {
        const result=await db.run('UPDATE devices SET revoked=1 WHERE branch_id=? AND device_id=?',a.branchId,input.targetId);
        if(!result.changes) fail('DEVICE_NOT_REGISTERED');
      } else {
        if(!await db.get('SELECT 1 FROM devices WHERE branch_id=? AND user_id=?',a.branchId,input.targetId))
          fail('USER_NOT_REGISTERED');
        await db.run('INSERT INTO blocked_users VALUES(?,?) ON CONFLICT(branch_id,user_id) DO NOTHING',a.branchId,input.targetId);
      }
      await audit(db,a,'revoke-'+input.kind,input.targetId,t);
      // Persist revocation even after the hub lease expires. No new snapshot
      // can authorize an expired hub; renewal includes all revoked identities.
      return {revoked:true,revocations:t<h.expires_at&&!(await suspensionFor(db,h))?await snapshot(db,h,t):null};
    });
  }
  return Object.freeze({begin,complete,maintenance,linkDevice,inspectLink,approveLink,status,listPairings,decidePairing,refreshRevocations,revoke,close:()=>registry.close()});
}
module.exports={createPilotIssuer,createPostgresPilotIssuer,challengeBytes};
