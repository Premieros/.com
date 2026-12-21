'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const {createHubSecurity,validateHubBootstrap}=require('./hub-security.cjs');
const {loadLocalUi}=require('./local-ui.cjs');

function createHub(config = {}) {
  const env=config.ignoreEnvironment===true?{}:process.env;
  const host = config.host || env.BRANCH_HUB_HOST || '127.0.0.1';
  const port = Number(config.port ?? env.BRANCH_HUB_PORT ?? 3847);
  const keyFile = config.tlsKey || env.BRANCH_HUB_TLS_KEY;
  const certFile = config.tlsCert || env.BRANCH_HUB_TLS_CERT;
  const token = config.token || env.BRANCH_HUB_TOKEN;
  const branchId = config.branchId || env.BRANCH_HUB_BRANCH_ID;
  const organizationId = config.organizationId || env.BRANCH_HUB_ORGANIZATION_ID;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('INVALID_PORT');
  if (!branchId || !/^[a-zA-Z0-9_-]{3,80}$/.test(branchId)) throw Error('BRANCH_ID_REQUIRED');
  const signedMode=config.security!=null;
  if (!signedMode && (typeof token!=='string'||token.length < 32)) throw Error('SECURE_BRANCH_TOKEN_REQUIRED');
  if (!organizationId || !/^[a-zA-Z0-9_-]{3,80}$/.test(organizationId)) throw Error('ORGANIZATION_ID_REQUIRED');
  // A LAN port MUST be encrypted. Plain HTTP is loopback-only for developer diagnostics.
  const loopback=host==='127.0.0.1'||host==='::1';
  if (!loopback && (!keyFile || !certFile)) {
    throw Error('LAN_REQUIRES_TLS_CERTIFICATE');
  }
  if (Boolean(keyFile) !== Boolean(certFile)) throw Error('TLS_KEY_AND_CERT_REQUIRED');
  if(!loopback&&!signedMode)throw Error('LAN_REQUIRES_SIGNED_ENROLLMENT');
  const allowedOrigin=config.allowedOrigin;
  if(allowedOrigin!==undefined){
    let origin;try{origin=new URL(allowedOrigin);}catch{throw Error('INVALID_ALLOWED_ORIGIN');}
    if(origin.origin!==allowedOrigin||!['http:','https:'].includes(origin.protocol)||
      (origin.protocol==='http:'&&(!loopback||!['127.0.0.1','[::1]','localhost'].includes(origin.hostname))))
       throw Error('INVALID_ALLOWED_ORIGIN');
  }
  // Static screen preview is explicitly isolated until trusted LAN enrollment.
  // The preview must never be attached to the legacy shared-token mode.
  if(config.localUiDir&&(!signedMode||!loopback))throw Error('LOCAL_UI_REQUIRES_SIGNED_LOOPBACK');
  const localUi=config.localUiDir?loadLocalUi(config.localUiDir):null;
  // Do not bind/mutate a new database for an invalid signed enrollment.
  if(signedMode)validateHubBootstrap(config.security,{organizationId,branchId});
  const dir = config.dataDir || env.BRANCH_HUB_DATA_DIR ||
    path.join(process.env.APPDATA || path.join(os.homedir(), '.premieros'), 'PremierOS', 'BranchHub', branchId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dir, 'branch-hub.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec('CREATE TABLE IF NOT EXISTS hub_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), organization_id TEXT NOT NULL, branch_id TEXT NOT NULL, installed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const identity = db.prepare('SELECT organization_id, branch_id FROM hub_identity WHERE singleton=1').get();
  if (identity && (identity.branch_id !== branchId || identity.organization_id !== organizationId)) {
    db.close();
    throw Error('BRANCH_BINDING_MISMATCH: existing local database belongs to another branch or organization');
  }
  if (!identity) db.prepare('INSERT INTO hub_identity(singleton, organization_id, branch_id) VALUES(1,?,?)').run(organizationId,branchId);
  db.exec(`CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('print')),
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','failed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(branch_id, idempotency_key)
  );`);
  // Persist operator-approved receipts independently of the cloud and survive process restarts.
  db.exec(`CREATE TABLE IF NOT EXISTS local_receipts (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    total_minor INTEGER NOT NULL CHECK(total_minor >= 0),
    currency TEXT NOT NULL CHECK(length(currency)=3),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(branch_id, idempotency_key)
  );`);
  db.exec(`CREATE TABLE IF NOT EXISTS sync_outbox (
    event_id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','acknowledged')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);
  // Never fall back from a signed database to the developer shared token.
  // Do not mix legacy synthetic receipts/print jobs with enrolled storage.
  let security;
  try{
    const enrolled=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='hub_security_state'").get();
    if(enrolled&&!signedMode)throw Error('SIGNED_ENROLLMENT_REQUIRED');
    if(signedMode&&!enrolled){
      const legacy=db.prepare('SELECT (SELECT count(*) FROM jobs)+(SELECT count(*) FROM local_receipts)+(SELECT count(*) FROM sync_outbox) AS n').get();
      if(legacy.n>0)throw Error('LEGACY_DRAFT_DATA_REVIEW_REQUIRED');
    }
    for(const [table,columns] of [['jobs',['device_id','created_by_user_id']],['local_receipts',['created_by_user_id']]]){
      const existing=new Set(db.prepare('PRAGMA table_info('+table+')').all().map(r=>r.name));
      for(const column of columns)if(!existing.has(column))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' TEXT');
    }
    if(signedMode)security=createHubSecurity(db,config.security,{organizationId,branchId});
  }catch(err){db.close();throw err;}
  function hasSignedState(){
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='hub_security_state'").get());
  }
  function assertWriteAuthority(actor){
    if(actor)security.assertCurrent(actor);
    else if(hasSignedState())throw Error('SIGNED_ENROLLMENT_REQUIRED');
  }
  // SQLite VACUUM INTO creates a consistent snapshot even while WAL is enabled.
  // Backups stay on the server, never returned by the HTTP API.
  function createLocalBackup() {
    const backupDir = path.join(dir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const filename = 'branch-' + new Date().toISOString().replace(/[:.]/g, '-') +
      '-' + crypto.randomUUID() + '.sqlite';
    const destination = path.join(backupDir, filename);
    db.exec('VACUUM INTO ' + "'" + destination.replaceAll("'", "''") + "'");
    try {
      const check = new DatabaseSync(destination, { readOnly: true });
      try {
        const outcome = check.prepare('PRAGMA quick_check').all();
        const identityCheck = check.prepare('SELECT organization_id,branch_id FROM hub_identity WHERE singleton=1').get();
        if (outcome.length !== 1 || outcome[0].quick_check !== 'ok' ||
          identityCheck?.organization_id !== organizationId || identityCheck?.branch_id !== branchId)
          throw Error('BACKUP_VERIFICATION_FAILED');
      } finally { check.close(); }
    } catch (error) { fs.rmSync(destination, { force:true }); throw error; }
    return { filename, bytes:fs.statSync(destination).size };
  }
  const send = (res, status, body) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(JSON.stringify(body));
  };
  const checkToken = (value) => {
    if(typeof value!=='string'||!/^Bearer /i.test(value))return false;
    const candidate = value.slice(7);
    const a = Buffer.from(candidate), b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const handler = async (req, res) => {
    if(signedMode&&config.security.isSuspended?.()===true)return send(res,403,{error:'HUB_CENTRALLY_SUSPENDED'});
    const origin=req.headers.origin;
    // Same-origin ES module requests may carry Origin even on loopback.
    // Only the finite static asset routes receive this exception. The signed
    // API retains its original, independently configured origin checks.
    if(localUi?.matches(req)){
      const address=server.address();
      const expected=new URL((keyFile?'https':'http')+'://'+(host==='::1'?'[::1]':host)+':'+address.port);
      if(req.headers.host!==expected.host||(origin!==undefined&&origin!==expected.origin))
        return send(res,403,{error:'ORIGIN_NOT_ALLOWED'});
      return localUi.serve(req,res);
    }
    if(origin!==undefined){
      if(typeof origin!=='string'||origin!==allowedOrigin)return send(res,403,{error:'ORIGIN_NOT_ALLOWED'});
      res.setHeader('access-control-allow-origin',origin);
      res.setHeader('vary','Origin');
    }
    if(req.method==='OPTIONS'){
      if(!origin)return send(res,403,{error:'ORIGIN_NOT_ALLOWED'});
      res.writeHead(204,{'access-control-allow-methods':'GET, POST, OPTIONS',
        'access-control-allow-headers':'Content-Type, Authorization, X-Premier-Request-Time, X-Premier-Request-Nonce, X-Premier-Request-Signature',
        'cache-control':'no-store'});return res.end();
    }
    const pathname=req.url||'/';
    if(pathname==='/health'&&req.method==='GET')return send(res,200,{ok:true,service:'premier-branch-hub',version:1});
    if(req.method!=='GET'&&req.method!=='POST')return send(res,405,{error:'METHOD_NOT_ALLOWED'});
    if(!signedMode){
      if(hasSignedState())return send(res,403,{error:'SIGNED_ENROLLMENT_REQUIRED'});
      if(!checkToken(req.headers.authorization))return send(res,401,{error:'UNAUTHORIZED'});
    }
    let body=Buffer.alloc(0),actor=null,item;
    if(req.method==='POST'){
      const chunks=[];let size=0;
      try{for await(const chunk of req){size+=chunk.length;if(size>65536)return send(res,413,{error:'PAYLOAD_TOO_LARGE'});chunks.push(chunk);}}
      catch{return send(res,400,{error:'INVALID_REQUEST_BODY'});}
      body=Buffer.concat(chunks);
    }else if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)>0){
      return send(res,400,{error:'UNEXPECTED_REQUEST_BODY'});
    }
    if(signedMode){
      try{actor=security.authenticate({method:req.method,url:pathname,headers:req.headers,body});}
      catch(err){
        const code=String(err.message||'UNAUTHORIZED');
        // Do not expose SQLite/runtime errors or arbitrary diagnostics over LAN.
        if(!/^(?:OFFLINE_|HUB_|REQUEST_|INVALID_)[A-Z0-9_]+$/.test(code))return send(res,503,{error:'LOCAL_AUTH_NOT_CONFIRMED'});
        return send(res,/SCOPE|PERMISSION|REVOKED|ROUTE/.test(code)?403:401,{error:code});
      }
    }
    if(req.method==='POST'){
      try{item=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}
      catch{return send(res,400,{error:'INVALID_REQUEST'});}
      if(!item||typeof item!=='object'||Array.isArray(item))return send(res,400,{error:'INVALID_REQUEST'});
    }
    if (pathname === '/api/v1/receipts' && req.method === 'GET') {
      const receipts = db.prepare('SELECT id,device_id,created_by_user_id,total_minor,currency,created_at FROM local_receipts WHERE branch_id=? ORDER BY created_at DESC LIMIT 100').all(branchId);
      return send(res, 200, { receipts });
    }
    if (pathname === '/api/v1/receipts' && req.method === 'POST') {
      try {
        if (item.organizationId !== organizationId || item.branchId !== branchId) return send(res, 403, { error: 'BRANCH_SCOPE_MISMATCH' });
        if(actor&&(item.deviceId!==actor.deviceId||Object.hasOwn(item,'createdByUserId')||Object.hasOwn(item,'userId')))
          return send(res,403,{error:'ACTOR_SCOPE_MISMATCH'});
        if (!/^[a-zA-Z0-9_-]{3,80}$/.test(item.deviceId || '') ||
          typeof item.idempotencyKey !== 'string' || item.idempotencyKey.length < 8 || item.idempotencyKey.length > 160 ||
          !Number.isSafeInteger(item.totalMinor) || item.totalMinor < 0 ||
          typeof item.currency !== 'string' || !/^[A-Z]{3}$/.test(item.currency) ||
          !item.receipt || typeof item.receipt !== 'object' || Array.isArray(item.receipt)) {
          return send(res, 400, { error: 'INVALID_RECEIPT' });
        }
        const canonical = JSON.stringify({deviceId:item.deviceId,...(actor?{createdByUserId:actor.userId}:{}),totalMinor:item.totalMinor,currency:item.currency,receipt:item.receipt});
        const id = crypto.randomUUID();
        let stored;
        let inserted = false;
        // The uniqueness check and outbox write must share a transaction.
        // Two LAN devices can retry the same receipt concurrently.
        db.exec('BEGIN IMMEDIATE');
        try {
          assertWriteAuthority(actor);
          const result = db.prepare('INSERT OR IGNORE INTO local_receipts(id,branch_id,device_id,idempotency_key,total_minor,currency,body,created_by_user_id) VALUES(?,?,?,?,?,?,?,?)')
            .run(id,branchId,item.deviceId,item.idempotencyKey,item.totalMinor,item.currency,canonical,actor?.userId??null);
          inserted = result.changes === 1;
          stored = db.prepare('SELECT id,body FROM local_receipts WHERE branch_id=? AND idempotency_key=?').get(branchId,item.idempotencyKey);
          if (inserted) {
            db.prepare('INSERT INTO sync_outbox(event_id,branch_id,entity_type,entity_id,payload) VALUES(?,?,?,?,?)')
              .run(stored.id,branchId,'receipt',stored.id,canonical);
          }
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        if (stored.body !== canonical) return send(res, 409, { error: 'IDEMPOTENCY_CONFLICT' });
        return send(res, inserted ? 201 : 200, { receiptId:stored.id, duplicated:!inserted, queuedForSync:true });
      } catch { return send(res, 503, { error: 'LOCAL_WRITE_NOT_CONFIRMED' }); }
    }
    if (pathname === '/api/v1/sync/pending' && req.method === 'GET') {
      // Read-only staging: no acknowledgement until cloud reconciliation exists.
      const events = db.prepare("SELECT event_id,entity_type,entity_id,payload,created_at FROM sync_outbox WHERE branch_id=? AND status='pending' ORDER BY created_at,event_id LIMIT 100").all(branchId);
      return send(res,200,{ events: events.map(e=>({...e,payload:JSON.parse(e.payload)})), cloudAcknowledgementImplemented:false });
    }
    if (pathname === '/api/v1/integrity' && req.method === 'GET') {
      const integrity = db.prepare('PRAGMA quick_check').all();
      const orphaned = db.prepare("SELECT count(*) AS count FROM local_receipts r LEFT JOIN sync_outbox o ON o.event_id=r.id AND o.branch_id=r.branch_id WHERE r.branch_id=? AND o.event_id IS NULL").get(branchId).count;
      const counts = db.prepare("SELECT (SELECT count(*) FROM local_receipts WHERE branch_id=?) AS receipts, (SELECT count(*) FROM sync_outbox WHERE branch_id=?) AS outbox").get(branchId,branchId);
      return send(res,200,{ ok:integrity.length===1 && integrity[0].quick_check==='ok' && orphaned===0, orphaned, ...counts });
    }
    if (pathname === '/api/v1/sync/status' && req.method === 'GET') {
      const row=db.prepare("SELECT count(*) pending FROM sync_outbox WHERE branch_id=? AND status='pending'").get(branchId);
      return send(res,200,{ pending:row.pending, onlineSyncImplemented:false });
    }
    if (pathname === '/api/v1/jobs' && req.method === 'GET') {
      const jobs = db.prepare('SELECT id,kind,status,created_at,device_id,created_by_user_id FROM jobs WHERE branch_id=? ORDER BY created_at DESC LIMIT 100').all(branchId);
      return send(res, 200, { jobs });
    }
    if (pathname === '/api/v1/jobs' && req.method === 'POST') {
      try {
        if (item.branchId !== branchId || item.organizationId !== organizationId) return send(res, 403, { error: 'BRANCH_SCOPE_MISMATCH' });
        if(actor&&((Object.hasOwn(item,'deviceId')&&item.deviceId!==actor.deviceId)||Object.hasOwn(item,'createdByUserId')||Object.hasOwn(item,'userId')))
          return send(res,403,{error:'ACTOR_SCOPE_MISMATCH'});
        if (item.kind !== 'print' || typeof item.idempotencyKey !== 'string' || item.idempotencyKey.length < 8 ||
            item.idempotencyKey.length > 160 || !item.payload || typeof item.payload !== 'object' || Array.isArray(item.payload)) {
          return send(res, 400, { error: 'INVALID_JOB' });
        }
        const id = crypto.randomUUID();
        const payload = JSON.stringify(item.payload);
        let job;
        db.exec('BEGIN IMMEDIATE');
        try{
          assertWriteAuthority(actor);
          db.prepare('INSERT OR IGNORE INTO jobs(id,branch_id,idempotency_key,kind,payload,device_id,created_by_user_id) VALUES(?,?,?,?,?,?,?)')
            .run(id, branchId, item.idempotencyKey, item.kind, payload, actor?.deviceId??null, actor?.userId??null);
          job=db.prepare('SELECT id,status,payload,device_id,created_by_user_id FROM jobs WHERE branch_id=? AND idempotency_key=?').get(branchId,item.idempotencyKey);
          db.exec('COMMIT');
        }catch(err){db.exec('ROLLBACK');throw err;}
        if (job.payload !== payload||(actor&&(job.device_id!==actor.deviceId||job.created_by_user_id!==actor.userId))) return send(res,409,{ error:'IDEMPOTENCY_CONFLICT' });
        return send(res, 202, { job: {id:job.id,status:job.status} });
      } catch { return send(res, 503, { error: 'LOCAL_WRITE_NOT_CONFIRMED' }); }
    }
    return send(res, 404, { error: 'NOT_FOUND' });
  };
  const handle=(req,res)=>{void handler(req,res).catch(()=>{if(!res.headersSent)send(res,503,{error:'LOCAL_REQUEST_NOT_CONFIRMED'});else res.destroy();});};
  let server;
  try{server=keyFile&&certFile
    ? https.createServer({key:fs.readFileSync(keyFile),cert:fs.readFileSync(certFile),minVersion:'TLSv1.2'},handle)
    : http.createServer(handle);
  }catch(err){db.close();throw err;}
  server.requestTimeout=15000;server.headersTimeout=10000;
  return { server, db, createLocalBackup, listen: () => new Promise((resolve,reject)=>{
    const onError=err=>reject(err);server.once('error',onError);
    server.listen(port,host,()=>{server.removeListener('error',onError);resolve(server.address());});
  }),
    close: () => new Promise(resolve => server.close(() => { db.close(); resolve(); })) };
}
if (require.main === module) {
  const hub = createHub();
  hub.listen().then(addr => console.log('Premier Branch Hub listening on', addr.address, addr.port));
}
module.exports = { createHub };

