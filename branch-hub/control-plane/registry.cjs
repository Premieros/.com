'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

// SQLite remains the single-process lab backend. Queue asynchronous callbacks
// for the same file: an await must never interleave two SQLite transactions.
const queues=new Map();
function sqliteRegistry(registryPath,keyFingerprint){
  const db=new DatabaseSync(registryPath);
  try{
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
      CREATE TABLE IF NOT EXISTS pairing_requests(request_id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('hub','device')),
        org_id TEXT NOT NULL,branch_id TEXT NOT NULL,user_id TEXT NOT NULL,public_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL,requested_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS pairing_scope_idx ON pairing_requests(branch_id,org_id,user_id,kind,fingerprint);
      CREATE INDEX IF NOT EXISTS pairing_expiry_idx ON pairing_requests(branch_id,org_id,expires_at);
      CREATE TABLE IF NOT EXISTS pairing_decisions(request_id TEXT PRIMARY KEY REFERENCES pairing_requests(request_id),
        decision TEXT NOT NULL CHECK(decision IN ('approve','deny')),decided_by TEXT NOT NULL,decided_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pairing_consumptions(request_id TEXT PRIMARY KEY REFERENCES pairing_decisions(request_id),
        consumed_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_link_requests(link_id TEXT PRIMARY KEY,origin TEXT NOT NULL,
        public_key TEXT NOT NULL,fingerprint TEXT NOT NULL,requested_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS hub_link_expiry_idx ON hub_link_requests(expires_at);
      CREATE TABLE IF NOT EXISTS hub_link_approvals(link_id TEXT PRIMARY KEY REFERENCES hub_link_requests(link_id),
        branch_id TEXT NOT NULL REFERENCES hubs(branch_id),owner_id TEXT NOT NULL,approved_at INTEGER NOT NULL,result_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_link_polls(link_id TEXT NOT NULL REFERENCES hub_link_requests(link_id),nonce TEXT NOT NULL,at_ms INTEGER NOT NULL,
        PRIMARY KEY(link_id,nonce));
      CREATE INDEX IF NOT EXISTS hub_link_poll_time_idx ON hub_link_polls(link_id,at_ms);
      CREATE TABLE IF NOT EXISTS hub_suspension_receipts(branch_id TEXT PRIMARY KEY REFERENCES hub_suspensions(branch_id),
        suspension_id TEXT NOT NULL,at_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_suspensions(branch_id TEXT PRIMARY KEY REFERENCES hubs(branch_id),
        suspension_id TEXT NOT NULL UNIQUE,decided_by TEXT NOT NULL,at_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_suspension_ack_nonces(branch_id TEXT NOT NULL REFERENCES hub_suspensions(branch_id),nonce TEXT NOT NULL,at_ms INTEGER NOT NULL,PRIMARY KEY(branch_id,nonce));
      CREATE TABLE IF NOT EXISTS hub_maintenance_requests(branch_id TEXT NOT NULL REFERENCES hubs(branch_id),
        nonce TEXT NOT NULL,operation TEXT NOT NULL CHECK(operation IN ('refresh','renew')),at_ms INTEGER NOT NULL,
        PRIMARY KEY(branch_id,nonce));
      CREATE INDEX IF NOT EXISTS hub_maintenance_time_idx ON hub_maintenance_requests(branch_id,at_ms);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,branch_id TEXT NOT NULL,
        user_id TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT NOT NULL,at_ms INTEGER NOT NULL);`);
    db.exec('BEGIN IMMEDIATE');
    try{
      const state=db.prepare('SELECT * FROM issuer_state WHERE singleton=1').get();
      if(state && state.key_fingerprint!==keyFingerprint) throw Error('ISSUER_KEY_CHANGE_REQUIRES_REVIEW');
      if(!state) db.prepare('INSERT INTO issuer_state VALUES(1,?,0)').run(keyFingerprint);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
  }catch(e){db.close();throw e;}
  const connection=Object.freeze({
    get:(sql,...args)=>db.prepare(sql).get(...args),
    all:(sql,...args)=>db.prepare(sql).all(...args),
    run:(sql,...args)=>db.prepare(sql).run(...args),
    lockState:()=>db.prepare('SELECT * FROM issuer_state WHERE singleton=1').get()
  });
  const queueKey=registryPath===':memory:'?Symbol():path.resolve(registryPath);
  let pending=0,closed=false;
  function transaction(fn){
    if(closed) return Promise.reject(Error('ISSUER_CLOSED'));
    pending++;
    const previous=queues.get(queueKey)||Promise.resolve();
    const operation=previous.then(async()=>{
      db.exec('BEGIN IMMEDIATE');
      try{const value=await fn(connection);db.exec('COMMIT');return value;}
      catch(e){db.exec('ROLLBACK');throw e;}
    });
    const tail=operation.catch(()=>{});
    queues.set(queueKey,tail);
    return operation.finally(()=>{pending--;if(queues.get(queueKey)===tail)queues.delete(queueKey);});
  }
  return Object.freeze({transaction,close(){if(pending)throw Error('ISSUER_BUSY');db.close();closed=true;}});
}

const integerColumns=new Set(['clock_ms','epoch','issued_at','expires_at','snapshot_sequence','revoked','n','expiresAt','requested_at','decided_at','consumed_at','at_ms','approved_at']);
function normalize(row){
  if(!row)return undefined;
  const result={...row};
  for(const column of integerColumns){
    if(Object.hasOwn(result,column)){
      const v=result[column];
      if(v===null&&['decided_at','consumed_at'].includes(column))continue;
      if(typeof v==='string'&&/^\d+$/.test(v))result[column]=Number(v);
      if(!Number.isSafeInteger(result[column])||result[column]<0)throw Error('REGISTRY_INTEGER_OUT_OF_RANGE');
    }
  }
  return result;
}
// All statements are static internal strings. The simple placeholder adapter
// is not a general SQL parser and never sees caller-supplied SQL.
function postgresRegistry(pool){
  if(!pool||typeof pool.connect!=='function')throw Error('POSTGRES_REGISTRY_POOL_REQUIRED');
  async function transaction(fn){
    const client=await pool.connect();
    let broken=false;
    try{
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL search_path TO pg_catalog, premier_hub_registry, pg_temp");
      await client.query("SET LOCAL statement_timeout = '5s'");
      await client.query("SET LOCAL lock_timeout = '3s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
      // The app must use an explicit non-owner, non-superuser issuer login.
      const role=(await client.query(`SELECT r.rolsuper,r.rolbypassrls,
        pg_has_role(current_user,'premier_hub_issuer','USAGE') AS issuer,
        pg_has_role(current_user,n.nspowner,'USAGE') AS owner
        FROM pg_roles r JOIN pg_namespace n ON n.nspname='premier_hub_registry'
        WHERE r.rolname=current_user`)).rows[0];
      if(!role||role.rolsuper||role.rolbypassrls||!role.issuer||role.owner)throw Error('POSTGRES_REGISTRY_ROLE_REQUIRED');
      const query=(sql,args)=>{let n=0;return client.query(sql.replace(/\?/g,()=>'$'+(++n)),args);};
      const conn=Object.freeze({
        get:async(sql,...args)=>normalize((await query(sql,args)).rows[0]),
        all:async(sql,...args)=>(await query(sql,args)).rows.map(normalize),
        run:async(sql,...args)=>({changes:(await query(sql,args)).rowCount}),
        lockState:async()=>normalize((await client.query('SELECT * FROM issuer_state WHERE singleton=1 FOR UPDATE')).rows[0])
      });
      const result=await fn(conn);
      // Never return signed credentials until COMMIT is confirmed. On unknown
      // commit result the caller must inspect state and obtain a fresh challenge.
      await client.query('COMMIT');
      return result;
    }catch(e){
      try{await client.query('ROLLBACK');}catch{broken=true;}
      throw e;
    }finally{client.release(broken?Error('REGISTRY_CONNECTION_UNCERTAIN'):undefined);}
  }
  // Ownership of the pool belongs to the server/host, not an issuer instance.
  return Object.freeze({transaction,close(){}});
}
module.exports={sqliteRegistry,postgresRegistry};
