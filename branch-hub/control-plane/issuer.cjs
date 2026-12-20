'use strict';
// Isolated control-plane prototype. NEVER package the signing key or this
// registry with a branch. A production transactional registry and a protected
// online authorization adapter are required before issuing live credentials.
const crypto = require('node:crypto');
const {sqliteRegistry,postgresRegistry}=require('./registry.cjs');

const HOUR = 3600000;
const CHALLENGE_MS = 120000;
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
function createPilotIssuer({registryPath,signingKey,authorizeOnline,now=Date.now}={}){
  if(typeof registryPath!=='string'||!registryPath)fail('PILOT_ISSUER_CONFIG_REQUIRED');
  const identity=signingIdentity(signingKey,authorizeOnline);
  return createIssuer(sqliteRegistry(registryPath,identity.keyFingerprint),identity,authorizeOnline,now);
}
async function createPostgresPilotIssuer({pool,signingKey,authorizeOnline,now=Date.now}={}){
  const identity=signingIdentity(signingKey,authorizeOnline);
  const registry=postgresRegistry(pool);
  // Schema and login are provisioned separately by an authorized operator.
  // Concurrent initializers agree on one key fingerprint, never overwrite it.
  await registry.transaction(async db=>{
    await db.run('INSERT INTO issuer_state(singleton,key_fingerprint,clock_ms) VALUES(1,?,0) ON CONFLICT(singleton) DO NOTHING',identity.keyFingerprint);
    const state=await db.lockState();
    if(!state||state.key_fingerprint!==identity.keyFingerprint)fail('ISSUER_KEY_CHANGE_REQUIRES_REVIEW');
  });
  return createIssuer(registry,identity,authorizeOnline,now);
}
function createIssuer(registry,{key,keyFingerprint},authorizeOnline,now){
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
  async function snapshot(db,h,t) {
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

  async function begin(session,input) {
    if(!exact(input,['kind','branchId','publicKey'])||!['hub','device'].includes(input.kind)) fail('INVALID_ENROLLMENT_REQUEST');
    publicKey(input.publicKey,input.kind);
    const a=await actor(session,input.branchId,input.kind==='hub');
    return transaction(async(t,db)=>{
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
        if(!h) {
          if(await db.get('SELECT 1 FROM hubs WHERE fingerprint=?',fingerprint)) fail('HUB_KEY_ALREADY_BOUND');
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
      if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
      if(!a.permissions.length||await db.get('SELECT 1 FROM blocked_users WHERE branch_id=? AND user_id=?',a.branchId,a.userId)) fail('PILOT_ACCESS_DENIED');
      let d=await db.get('SELECT * FROM devices WHERE public_key=?',c.publicKey);
      if(d&&(d.branch_id!==a.branchId||d.user_id!==a.userId||d.revoked)) fail('DEVICE_KEY_ALREADY_BOUND_OR_REVOKED');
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
  async function status(session,branchId) {
    const a=await actor(session,branchId,true);
    return transaction(async(t,db)=>{
      const h=await db.get('SELECT * FROM hubs WHERE branch_id=?',a.branchId);
      if(!h) return {registered:false};
      if(h.org_id!==a.organizationId) fail('HUB_NOT_REGISTERED');
      return {registered:true,hubId:h.hub_id,epoch:h.epoch,expiresAt:h.expires_at,
        leaseExpired:t>=h.expires_at,registeredBy:h.registered_by,
        devices:await db.all('SELECT device_id AS "deviceId",user_id AS "userId",revoked FROM devices WHERE branch_id=? ORDER BY device_id',a.branchId)};
    });
  }
  async function refreshRevocations(session,branchId) {
    const a=await actor(session,branchId,true);
    return transaction(async(t,db)=>snapshot(db,await hubFor(db,a),t));
  }
  async function revoke(session,input) {
    if(!exact(input,['branchId','kind','targetId'])||!['device','user'].includes(input.kind)||!validId(input.targetId))
      fail('INVALID_REVOCATION_REQUEST');
    const a=await actor(session,input.branchId,true);
    return transaction(async(t,db)=>{
      const h=await hubFor(db,a);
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
      return {revoked:true,revocations:t<h.expires_at?await snapshot(db,h,t):null};
    });
  }
  return Object.freeze({begin,complete,status,refreshRevocations,revoke,close:()=>registry.close()});
}
module.exports={createPilotIssuer,createPostgresPilotIssuer,challengeBytes};
