'use strict';
// Isolated control-plane prototype. NEVER package the signing key or this
// registry with a branch. A production transactional registry and a protected
// online authorization adapter are required before issuing live credentials.
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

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

function createPilotIssuer({ registryPath, signingKey, authorizeOnline, now=Date.now } = {}) {
  if (typeof registryPath !== 'string' || !registryPath || typeof authorizeOnline !== 'function')
    fail('PILOT_ISSUER_CONFIG_REQUIRED');
  let key;
  try {
    key = signingKey?.type === 'private' ? signingKey : crypto.createPrivateKey(signingKey);
    if (key.asymmetricKeyType !== 'ed25519') fail('INVALID_ISSUER_KEY');
  } catch { fail('INVALID_ISSUER_KEY'); }
  const keyFingerprint = digest(crypto.createPublicKey(key).export({type:'spki',format:'der'}));
  const db = new DatabaseSync(registryPath);
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS issuer_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        key_fingerprint TEXT NOT NULL, clock_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hubs(branch_id TEXT PRIMARY KEY,org_id TEXT NOT NULL,hub_id TEXT NOT NULL UNIQUE,
        fingerprint TEXT NOT NULL UNIQUE,epoch INTEGER NOT NULL CHECK(epoch=1),
        issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,snapshot_sequence INTEGER NOT NULL DEFAULT 0,
        registered_by TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices(device_id TEXT PRIMARY KEY,branch_id TEXT NOT NULL REFERENCES hubs(branch_id),
        user_id TEXT NOT NULL,public_key TEXT NOT NULL UNIQUE,revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS blocked_users(branch_id TEXT NOT NULL REFERENCES hubs(branch_id),user_id TEXT NOT NULL,
        PRIMARY KEY(branch_id,user_id));
      CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,kind TEXT NOT NULL,org_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,user_id TEXT NOT NULL,public_key TEXT NOT NULL,expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,branch_id TEXT NOT NULL,
        user_id TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT NOT NULL,at_ms INTEGER NOT NULL);`);
    db.exec('BEGIN IMMEDIATE');
    try {
      const state=db.prepare('SELECT * FROM issuer_state WHERE singleton=1').get();
      if(state && state.key_fingerprint!==keyFingerprint) fail('ISSUER_KEY_CHANGE_REQUIRES_REVIEW');
      if(!state) db.prepare('INSERT INTO issuer_state VALUES(1,?,0)').run(keyFingerprint);
      db.exec('COMMIT');
    } catch(e) { db.exec('ROLLBACK'); throw e; }
  } catch(e) { db.close(); throw e; }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const t = now(), state=db.prepare('SELECT * FROM issuer_state WHERE singleton=1').get();
      if(!Number.isSafeInteger(t)||t<state.clock_ms) fail('ISSUER_CLOCK_ROLLBACK');
      if(state.key_fingerprint!==keyFingerprint) fail('ISSUER_KEY_CHANGE_REQUIRES_REVIEW');
      db.prepare('UPDATE issuer_state SET clock_ms=? WHERE singleton=1').run(t);
      const result=fn(t);
      db.exec('COMMIT');
      return result;
    } catch(e) { db.exec('ROLLBACK'); throw e; }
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
  function hubFor(a) {
    const h=db.prepare('SELECT * FROM hubs WHERE branch_id=?').get(a.branchId);
    if(!h||h.org_id!==a.organizationId) fail('HUB_NOT_REGISTERED');
    return h;
  }
  function audit(a,action,target,t) {
    db.prepare('INSERT INTO audit(branch_id,user_id,action,target_id,at_ms) VALUES(?,?,?,?,?)')
      .run(a.branchId,a.userId,action,target,t);
  }
  function snapshot(h,t) {
    if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
    const deviceIds=db.prepare('SELECT device_id FROM devices WHERE branch_id=? AND revoked=1 ORDER BY device_id')
      .all(h.branch_id).map(row=>row.device_id);
    const userIds=db.prepare('SELECT user_id FROM blocked_users WHERE branch_id=? ORDER BY user_id')
      .all(h.branch_id).map(row=>row.user_id);
    // The verifier accepts at most 1024 IDs and 64 KiB of encoded claims.
    if(deviceIds.length>256||userIds.length>256) fail('REVOCATION_CAPACITY_REQUIRES_REVIEW');
    const sequence=h.snapshot_sequence+1;
    if(!Number.isSafeInteger(sequence)) fail('SNAPSHOT_SEQUENCE_EXHAUSTED');
    db.prepare('UPDATE hubs SET snapshot_sequence=? WHERE branch_id=?').run(sequence,h.branch_id);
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
    return transaction(t=>{
      if(input.kind==='device') {
        const h=hubFor(a);
        if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
        if(!a.permissions.length) fail('PILOT_ACCESS_DENIED');
      }
      db.prepare('DELETE FROM challenges WHERE expires_at<=?').run(t);
      // Bound pending challenges for each user/branch without trusting a client rate limiter.
      if(db.prepare('SELECT count(*) n FROM challenges WHERE user_id=? AND branch_id=?')
        .get(a.userId,a.branchId).n>=10) fail('TOO_MANY_PENDING_CHALLENGES');
      const c={kind:input.kind,id:randomId(),organizationId:a.organizationId,branchId:a.branchId,
        userId:a.userId,publicKey:input.publicKey,expiresAt:t+CHALLENGE_MS};
      db.prepare('INSERT INTO challenges VALUES(?,?,?,?,?,?,?)')
        .run(c.id,c.kind,c.organizationId,c.branchId,c.userId,c.publicKey,c.expiresAt);
      return c;
    });
  }
  async function complete(session,input) {
    if(!exact(input,['challengeId','proof'])||!validId(input.challengeId)) fail('INVALID_ENROLLMENT_REQUEST');
    const lookup=db.prepare('SELECT * FROM challenges WHERE id=?').get(input.challengeId);
    if(!lookup) fail('ENROLLMENT_CHALLENGE_UNKNOWN');
    // Re-read current online authority after proof creation, not just at begin.
    const a=await actor(session,lookup.branch_id,lookup.kind==='hub');
    return transaction(t=>{
      const row=db.prepare('SELECT * FROM challenges WHERE id=?').get(input.challengeId);
      if(!row||row.expires_at<=t) fail('ENROLLMENT_CHALLENGE_EXPIRED_OR_USED');
      if(row.user_id!==a.userId||row.org_id!==a.organizationId||row.branch_id!==a.branchId)
        fail('ENROLLMENT_ACTOR_MISMATCH');
      const c=toChallenge(row), pub=publicKey(c.publicKey,c.kind), sig=bytes(input.proof,64);
      if(sig.length!==64||!crypto.verify(c.kind==='hub'?null:'sha256',challengeBytes(c),
        c.kind==='hub'?pub:{key:pub,dsaEncoding:'ieee-p1363'},sig)) fail('ENROLLMENT_PROOF_INVALID');
      db.prepare('DELETE FROM challenges WHERE id=?').run(c.id);
      if(c.kind==='hub') {
        const fingerprint=digest(pub.export({type:'spki',format:'der'}));
        let h=db.prepare('SELECT * FROM hubs WHERE branch_id=?').get(a.branchId);
        if(h && (h.org_id!==a.organizationId||h.fingerprint!==fingerprint)) fail('HUB_REPLACEMENT_REQUIRES_REVIEW');
        if(!h) {
          if(db.prepare('SELECT 1 FROM hubs WHERE fingerprint=?').get(fingerprint)) fail('HUB_KEY_ALREADY_BOUND');
          db.prepare('INSERT INTO hubs(branch_id,org_id,hub_id,fingerprint,epoch,issued_at,expires_at,registered_by) VALUES(?,?,?,?,1,?,?,?)')
            .run(a.branchId,a.organizationId,randomId(),fingerprint,t,t+HUB_LEASE,a.userId);
        } else {
          // Never overlap two keys or overwrite branch identity. Renewal rolls the
          // lease forward. Existing grants need reissue when the new enrollment
          // has a later issued_at; old offline authority expires independently.
          db.prepare('UPDATE hubs SET issued_at=?,expires_at=? WHERE branch_id=?')
            .run(t,t+HUB_LEASE,a.branchId);
        }
        const action=h?'hub-renewed':'hub-registered';
        h=hubFor(a);
        audit(a,action,h.hub_id,t);
        return {hubId:h.hub_id,epoch:h.epoch,enrollment:enrollment(h),revocations:snapshot(h,t)};
      }
      const h=hubFor(a);
      if(t>=h.expires_at) fail('HUB_LEASE_EXPIRED');
      if(!a.permissions.length||db.prepare('SELECT 1 FROM blocked_users WHERE branch_id=? AND user_id=?')
        .get(a.branchId,a.userId)) fail('PILOT_ACCESS_DENIED');
      let d=db.prepare('SELECT * FROM devices WHERE public_key=?').get(c.publicKey);
      if(d&&(d.branch_id!==a.branchId||d.user_id!==a.userId||d.revoked)) fail('DEVICE_KEY_ALREADY_BOUND_OR_REVOKED');
      if(!d) {
        if(db.prepare('SELECT count(*) n FROM devices WHERE branch_id=?').get(a.branchId).n>=256)
          fail('DEVICE_CAPACITY_REQUIRES_REVIEW');
        const deviceId=randomId();
        db.prepare('INSERT INTO devices(device_id,branch_id,user_id,public_key) VALUES(?,?,?,?)')
          .run(deviceId,a.branchId,a.userId,c.publicKey);
        d=db.prepare('SELECT * FROM devices WHERE device_id=?').get(deviceId);
      }
      const grantId=randomId(), expiresAt=Math.min(t+GRANT_LEASE,h.expires_at);
      const grant=envelope({format:1,type:'hub-user-grant',...scope(h),grantId,deviceId:d.device_id,userId:a.userId,
        devicePublicKey:d.public_key,permissions:a.permissions,issuedAt:t,expiresAt},key);
      audit(a,'device-grant-issued',d.device_id,t);
      return {deviceId:d.device_id,grantId,expiresAt,grant};
    });
  }
  async function status(session,branchId) {
    const a=await actor(session,branchId,true);
    return transaction(t=>{
      const h=db.prepare('SELECT * FROM hubs WHERE branch_id=?').get(a.branchId);
      if(!h) return {registered:false};
      if(h.org_id!==a.organizationId) fail('HUB_NOT_REGISTERED');
      return {registered:true,hubId:h.hub_id,epoch:h.epoch,expiresAt:h.expires_at,
        leaseExpired:t>=h.expires_at,registeredBy:h.registered_by,
        devices:db.prepare('SELECT device_id AS deviceId,user_id AS userId,revoked FROM devices WHERE branch_id=? ORDER BY device_id').all(a.branchId)};
    });
  }
  async function refreshRevocations(session,branchId) {
    const a=await actor(session,branchId,true);
    return transaction(t=>snapshot(hubFor(a),t));
  }
  async function revoke(session,input) {
    if(!exact(input,['branchId','kind','targetId'])||!['device','user'].includes(input.kind)||!validId(input.targetId))
      fail('INVALID_REVOCATION_REQUEST');
    const a=await actor(session,input.branchId,true);
    return transaction(t=>{
      const h=hubFor(a);
      if(input.kind==='device') {
        const result=db.prepare('UPDATE devices SET revoked=1 WHERE branch_id=? AND device_id=?').run(a.branchId,input.targetId);
        if(!result.changes) fail('DEVICE_NOT_REGISTERED');
      } else {
        if(!db.prepare('SELECT 1 FROM devices WHERE branch_id=? AND user_id=?').get(a.branchId,input.targetId))
          fail('USER_NOT_REGISTERED');
        db.prepare('INSERT OR IGNORE INTO blocked_users VALUES(?,?)').run(a.branchId,input.targetId);
      }
      audit(a,'revoke-'+input.kind,input.targetId,t);
      // Persist revocation even after the hub lease expires. No new snapshot
      // can authorize an expired hub; renewal includes all revoked identities.
      return {revoked:true,revocations:t<h.expires_at?snapshot(h,t):null};
    });
  }
  return Object.freeze({begin,complete,status,refreshRevocations,revoke,close:()=>db.close()});
}
module.exports={createPilotIssuer,challengeBytes};
