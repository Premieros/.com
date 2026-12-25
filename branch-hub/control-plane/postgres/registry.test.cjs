'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Pool}=require('pg');
const {createPostgresPilotIssuer,challengeBytes}=require('../issuer.cjs');
const {createHub}=require('../../server.cjs');
const {validateHubBootstrap}=require('../../hub-security.cjs');
const {signLink}=require('../../link-proof.cjs');
const {signMaintenance}=require('../../maintenance-proof.cjs');
const HOUR=3600000;
const base=Date.parse('2026-12-20T12:00:00Z');
const spki=key=>key.export({type:'spki',format:'der'}).toString('base64url');
const keys=()=>crypto.generateKeyPairSync('ed25519');
const deviceKeys=()=>crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const proof=(c,k)=>crypto.sign(c.kind==='hub'?null:'sha256',challengeBytes(c),
 c.kind==='hub'?k:{key:k,dsaEncoding:'ieee-p1363'}).toString('base64url');
const claim=v=>JSON.parse(Buffer.from(v.split('.')[0],'base64url'));

// This suite provisions ONLY a fresh local service-container database.
// Refuse arbitrary connections or a pre-existing registry. No environment
// fallback to SUPABASE_* / DATABASE_URL and no DROP/DELETE of existing data.
const adminUrl=new URL(process.env.HUB_TEST_ADMIN_URL||'invalid:');
if(process.env.HUB_REGISTRY_DISPOSABLE_TEST!=='yes'||adminUrl.protocol!=='postgres:'||
 adminUrl.hostname!=='127.0.0.1'||adminUrl.pathname!=='/premier_hub_registry_test'||
 adminUrl.username!=='postgres'||adminUrl.search||adminUrl.hash)throw Error('DISPOSABLE_LOOPBACK_POSTGRES_REQUIRED');

test('PostgreSQL private registry integration',async t=>{
 const admin=new Pool({connectionString:adminUrl.toString(),max:2,connectionTimeoutMillis:5000});
 t.after(()=>admin.end());
 const check=(await admin.query("SELECT current_database() db, current_user usr, to_regnamespace('premier_hub_registry') existing")).rows[0];
 assert.equal(check.db,'premier_hub_registry_test');assert.equal(check.usr,'postgres');assert.equal(check.existing,null);
 // Random ephemeral password for a dedicated non-owner, non-bypass login.
 const password=crypto.randomBytes(24).toString('hex');
 await admin.query('CREATE ROLE premier_hub_issuer NOLOGIN NOSUPERUSER NOBYPASSRLS');
 await admin.query("CREATE ROLE premier_hub_registry_test_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '"+password+"'");
 await admin.query('GRANT premier_hub_issuer TO premier_hub_registry_test_login');
 await admin.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN');
 await admin.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));
 const connectionUrl=new URL(adminUrl);
 connectionUrl.username='premier_hub_registry_test_login';connectionUrl.password=password;
 const pool=new Pool({connectionString:connectionUrl.toString(),max:3,connectionTimeoutMillis:5000});
 const secondPool=new Pool({connectionString:connectionUrl.toString(),max:3,connectionTimeoutMillis:5000});
 t.after(async()=>{await pool.end();await secondPool.end();});
 let clock=base;
 const central=keys(),hubKey=keys(),otherHub=keys(),dev=deviceKeys();
 const branchId='branch_001',organizationId='org_001';
 const actors=new Map([
  ['manager',{branchId,organizationId,userId:'manager_001',pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}],
  ['cashier',{branchId,organizationId,userId:'cashier_001',pilotEnabled:true,canManage:false,permissions:['hub.receipts.read','hub.receipts.write']}],
  ['other',{branchId:'branch_002',organizationId:'org_002',userId:'manager_002',pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}]
 ]);
 let maintenanceAllowed=true;
 const opts={pool,signingKey:central.privateKey,now:()=>clock,
  authorizeRegisteredHub:async scope=>maintenanceAllowed&&scope.branchId===branchId&&scope.organizationId===organizationId&&scope.userId==='manager_001',
  authorizeOnline:async(session,branch)=>{const a=actors.get(session);return a?.branchId===branch?a:null;}};
 let issuer,otherIssuer,hub,device;
 async function begin(i,session,kind,key,branch=branchId){
  return i.begin(session,{kind,branchId:branch,publicKey:spki(key.publicKey)});
 }
 async function complete(i,session,c,key){
  return i.complete(session,{challengeId:c.id,proof:proof(c,key.privateKey)});
 }
 async function approve(i,r,branch=branchId){
  assert.equal(r.pending,true);
  return i.decidePairing(branch===branchId?'manager':'other',{branchId:branch,requestId:r.requestId,fingerprint:r.fingerprint,decision:'approve'});
 }
 async function request(i,session,kind,key,branch=branchId){
  return complete(i,session,await begin(i,session,kind,key,branch),key);
 }
 async function enroll(i,session,kind,key,branch=branchId){
  const r=await request(i,session,kind,key,branch);
  if(!r.pending)return r;
  await approve(i,r,branch);
  return request(i,session,kind,key,branch);
 }
 await t.test('least privilege: browser/service roles denied; owner denied; issuer cannot modify identity/audit or delete records',async()=>{
  for(const role of ['anon','authenticated','service_role']){
   const c=await admin.connect();
   try{
    await c.query('BEGIN');await c.query('SET LOCAL ROLE '+role);
    await assert.rejects(c.query('SELECT * FROM premier_hub_registry.hubs'),e=>e.code==='42501');
   }finally{await c.query('ROLLBACK');c.release();}
  }
  await assert.rejects(createPostgresPilotIssuer({...opts,pool:admin}),/POSTGRES_REGISTRY_ROLE_REQUIRED/);
  for(const sql of ["UPDATE premier_hub_registry.hubs SET org_id='org_999'",
    'DELETE FROM premier_hub_registry.hubs','DELETE FROM premier_hub_registry.devices',
    'DELETE FROM premier_hub_registry.issuer_state',
    'DELETE FROM premier_hub_registry.pairing_requests',
    "UPDATE premier_hub_registry.pairing_decisions SET decision='approve'",
    'DELETE FROM premier_hub_registry.pairing_consumptions',
    'DELETE FROM premier_hub_registry.hub_maintenance_requests',
    'DELETE FROM premier_hub_registry.hub_suspensions',
    "UPDATE premier_hub_registry.hub_suspensions SET decided_by='manager_999'",
    "UPDATE premier_hub_registry.hub_maintenance_requests SET operation='renew'",
    "UPDATE premier_hub_registry.audit SET action='hub-renewed'",
    'SELECT * FROM premier_hub_registry.audit','TRUNCATE premier_hub_registry.hubs CASCADE']){
   await assert.rejects(pool.query(sql),e=>e.code==='42501');
  }
  [issuer,otherIssuer]=await Promise.all([createPostgresPilotIssuer(opts),createPostgresPilotIssuer({...opts,pool:secondPool})]);
  await assert.rejects(createPostgresPilotIssuer({...opts,signingKey:keys().privateKey}),/ISSUER_KEY_CHANGE_REQUIRES_REVIEW/);
 });
 await t.test('two instances racing first registration get exactly one hub and one audit entry',async()=>{
  await assert.rejects(begin(issuer,'cashier','hub',hubKey),/PILOT_ACCESS_DENIED/);
  const r1=await request(issuer,'manager','hub',hubKey),r2=await request(otherIssuer,'manager','hub',otherHub);
  assert.equal((await issuer.status('manager',branchId)).registered,false);
  await assert.rejects(otherIssuer.decidePairing('other',{branchId:'branch_002',requestId:r1.requestId,fingerprint:r1.fingerprint,decision:'approve'}),/PAIRING_UNKNOWN_EXPIRED_OR_MISMATCH/);
  await approve(issuer,r1);await approve(otherIssuer,r2);
  assert.equal((await issuer.status('manager',branchId)).registered,false);
  const c1=await begin(issuer,'manager','hub',hubKey),c2=await begin(otherIssuer,'manager','hub',otherHub);
  const results=await Promise.allSettled([complete(issuer,'manager',c1,hubKey),complete(otherIssuer,'manager',c2,otherHub)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const losing=results.find(r=>r.status==='rejected');
  assert.match(losing.reason.message,/HUB_REPLACEMENT_REQUIRES_REVIEW/);
  const winnerIndex=results.findIndex(r=>r.status==='fulfilled');
  hub=results[winnerIndex].value;
  const winningKey=winnerIndex===0?hubKey:otherHub;
  const losingKey=winnerIndex===0?otherHub:hubKey;
  // Store keys in scoped variables via the result, not in the registry.
  hub={...hub,winningKey,losingKey};
  assert.equal((await issuer.status('manager',branchId)).hubId,hub.hubId);
  assert.equal((await admin.query("SELECT count(*) n FROM premier_hub_registry.audit WHERE action='hub-registered'")).rows[0].n,'1');
  await assert.rejects(enroll(issuer,'other','hub',winningKey,'branch_002'),/HUB_KEY_ALREADY_BOUND/);
  await assert.rejects(issuer.status('other',branchId),/PILOT_ACCESS_DENIED/);
 });
 await t.test('one-use challenge across connections, changed permission and wrong key rejected',async()=>{
  await approve(issuer,await request(issuer,'cashier','device',dev));
  const c=await begin(issuer,'cashier','device',dev);
  await assert.rejects(complete(issuer,'cashier',c,deviceKeys()),/ENROLLMENT_PROOF_INVALID/);
  actors.get('cashier').permissions=['hub.receipts.read'];
  const outcomes=await Promise.allSettled([complete(issuer,'cashier',c,dev),complete(otherIssuer,'cashier',c,dev)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.match(outcomes.find(r=>r.status==='rejected').reason.message,/ENROLLMENT_CHALLENGE_(UNKNOWN|EXPIRED_OR_USED)/);
  device=outcomes.find(r=>r.status==='fulfilled').value;
  assert.deepEqual(claim(device.grant).permissions,['hub.receipts.read']);
  assert.equal((await issuer.status('manager',branchId)).devices[0].deviceId,device.deviceId);
  assert.equal(claim(device.grant).issuedAt,base); // PG bigint -> checked number
 });
 await t.test('signed PostgreSQL issuer envelopes reach real local HTTP server; revocation survives new issuer instance',async()=>{
  // Use the browser Web Crypto device, so this checks parity all the way through
  // the existing local verifier, without relying on mocked signature checking.
  const {createDeviceIdentity,signDeviceEnrollmentChallenge,createLocalHubClient}=await import('../../client-proof.mjs');
  const identity=await createDeviceIdentity(crypto.webcrypto);
  const c=await issuer.begin('cashier',{kind:'device',branchId,publicKey:identity.publicKeySpki});
  const signature=await signDeviceEnrollmentChallenge(identity,c,{branchId,organizationId,userId:'cashier_001'},crypto.webcrypto,()=>clock);
  const pending=await issuer.complete('cashier',{challengeId:c.id,proof:signature});
  await approve(otherIssuer,pending);
  const c2=await issuer.begin('cashier',{kind:'device',branchId,publicKey:identity.publicKeySpki});
  const d=await issuer.complete('cashier',{challengeId:c2.id,proof:await signDeviceEnrollmentChallenge(identity,c2,{branchId,organizationId,userId:'cashier_001'},crypto.webcrypto,()=>clock)});
  const security={trustedPublicKey:central.publicKey,hubPrivateKey:hub.winningKey.privateKey,
    enrollment:hub.enrollment,revocations:hub.revocations,now:()=>clock};
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-pg-http-'));
  const config={dataDir,host:'127.0.0.1',port:0,branchId,organizationId,security};
  let local=createHub(config);
  try{
   let {port}=await local.listen();
   const client=()=>createLocalHubClient({origin:'http://127.0.0.1:'+port,grant:d.grant,
    privateKey:identity.privateKey,now:()=>clock,webCrypto:crypto.webcrypto,allowLoopbackHttp:true});
   assert.equal((await client().request('GET','/api/v1/receipts')).status,200);
   assert.equal((await client().request('GET','/api/v1/jobs')).status,403);
   const revoked=await otherIssuer.revoke('manager',{branchId,kind:'device',targetId:d.deviceId});
   await local.close();local=null;
   issuer=await createPostgresPilotIssuer(opts);
   const rev=await issuer.refreshRevocations('manager',branchId);
   assert.ok(claim(rev).sequence>claim(revoked.revocations).sequence);
   local=createHub({...config,security:{...security,revocations:rev}});({port}=await local.listen());
   assert.equal((await client().request('GET','/api/v1/receipts')).data.error,'OFFLINE_GRANT_REVOKED');
   assert.equal((await issuer.status('manager',branchId)).devices.find(x=>x.deviceId===d.deviceId).revoked,1);
  }finally{if(local)await local.close();fs.rmSync(dataDir,{recursive:true,force:true});}
 });
 await t.test('lease expiration does not release ownership; user revocation and sequence durable',async()=>{
  clock+=25*HOUR;
  await assert.rejects(enroll(issuer,'manager','hub',hub.losingKey),/HUB_REPLACEMENT_REQUIRES_REVIEW/);
  const revoked=await issuer.revoke('manager',{branchId,kind:'user',targetId:'cashier_001'});
  assert.equal(revoked.revocations,null);
  const renewed=await enroll(otherIssuer,'manager','hub',hub.winningKey);
  assert.equal(renewed.hubId,hub.hubId);assert.ok(claim(renewed.revocations).sequence>claim(hub.revocations).sequence);
  assert.deepEqual(claim(renewed.revocations).userIds,['cashier_001']);
  validateHubBootstrap({trustedPublicKey:central.publicKey,hubPrivateKey:hub.winningKey.privateKey,
   enrollment:renewed.enrollment,revocations:renewed.revocations,now:()=>clock},{organizationId,branchId});
  await assert.rejects(enroll(issuer,'cashier','device',deviceKeys()),/PILOT_ACCESS_DENIED/);
  clock-=1;await assert.rejects(otherIssuer.status('manager',branchId),/ISSUER_CLOCK_ROLLBACK/);clock+=1;
 });
 await t.test('failed proof and transaction do not generate audit or consume challenge',async()=>{
  const c=await begin(issuer,'manager','hub',hub.winningKey);
  const before=(await admin.query('SELECT count(*) n FROM premier_hub_registry.audit')).rows[0].n;
  await assert.rejects(complete(issuer,'manager',c,hub.losingKey),/ENROLLMENT_PROOF_INVALID/);
  assert.equal((await admin.query('SELECT count(*) n FROM premier_hub_registry.audit')).rows[0].n,before);
  assert.equal((await complete(issuer,'manager',c,hub.winningKey)).hubId,hub.hubId);
 });
 await t.test('signed maintenance is one-use across PostgreSQL connections; denial is fail-closed; refresh preserves renewal',async()=>{
  const origin='https://pilot.example.test';
  const newProof=operation=>signMaintenance({operation,origin,organizationId,branchId,hubId:hub.hubId,epoch:hub.epoch,
   privateKey:hub.winningKey.privateKey,issuedAt:clock});
  const before=await issuer.status('manager',branchId),p=newProof('refresh');
  const outcomes=await Promise.allSettled([issuer.maintenance(p),otherIssuer.maintenance(p)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.match(outcomes.find(r=>r.status==='rejected').reason.message,/HUB_MAINTENANCE_REPLAY/);
  const first=outcomes.find(r=>r.status==='fulfilled').value;
  assert.equal(claim(first.enrollment).expiresAt,before.expiresAt);
  assert.deepEqual(claim(first.revocations).userIds,['cashier_001']);
  assert.equal((await admin.query('SELECT count(*) n FROM premier_hub_registry.hub_maintenance_requests')).rows[0].n,'1');
  clock+=60000;maintenanceAllowed=false;
  await assert.rejects(issuer.maintenance(newProof('renew')),/HUB_MAINTENANCE_DENIED/);
  assert.equal((await issuer.status('manager',branchId)).expiresAt,before.expiresAt);
  maintenanceAllowed=true;clock+=24*HOUR;
  const renewed=await otherIssuer.maintenance(newProof('renew'));
  assert.equal(renewed.hubId,hub.hubId);assert.ok(claim(renewed.enrollment).expiresAt>before.expiresAt);
  clock+=60000;
  const retrieved=await issuer.maintenance(newProof('renew'));
  assert.equal(retrieved.enrollment,renewed.enrollment);
  assert.ok(claim(retrieved.revocations).sequence>claim(renewed.revocations).sequence);
  assert.equal((await admin.query('SELECT count(*) n FROM premier_hub_registry.hub_maintenance_requests')).rows[0].n,'3');
 });

 await t.test('terminal hub suspension across PostgreSQL instances is audited once and delivered despite authority outage',async()=>{
  clock+=60000;
  const input={branchId,kind:'hub',targetId:hub.hubId};
  const decisions=await Promise.all([issuer.revoke('manager',input),otherIssuer.revoke('manager',input)]);
  assert.ok(decisions.every(x=>x.suspended===true&&x.deliveryPending===true));
  assert.equal((await admin.query("SELECT count(*) n FROM premier_hub_registry.audit WHERE action='hub-suspended'")).rows[0].n,'1');
  assert.equal((await issuer.status('manager',branchId)).suspendedAt,clock);
  await assert.rejects(begin(otherIssuer,'manager','hub',hub.winningKey),/HUB_CENTRALLY_SUSPENDED/);
  maintenanceAllowed=false;
  const proof=signMaintenance({operation:'renew',origin:'https://pilot.example.test',organizationId,branchId,hubId:hub.hubId,epoch:hub.epoch,privateKey:hub.winningKey.privateKey,issuedAt:clock});
  const result=await issuer.maintenance(proof);
  assert.equal(claim(result.suspension).type,'hub-suspension');
  await assert.rejects(otherIssuer.maintenance(proof),/HUB_MAINTENANCE_REPLAY/);
  clock+=60000;
  const again=await otherIssuer.maintenance(signMaintenance({operation:'renew',origin:'https://pilot.example.test',organizationId,branchId,hubId:hub.hubId,epoch:hub.epoch,privateKey:hub.winningKey.privateKey,issuedAt:clock}));
  assert.deepEqual(again,result);
  assert.equal((await issuer.status('manager',branchId)).suspensionReceived,false);
  const ack=signMaintenance({operation:'ack-stop',origin:'https://pilot.example.test',organizationId,branchId,hubId:hub.hubId,epoch:hub.epoch,privateKey:hub.winningKey.privateKey,issuedAt:clock,suspensionId:claim(result.suspension).suspensionId});
  const results=await Promise.allSettled([issuer.maintenance(ack),otherIssuer.maintenance(ack)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.match(results.find(r=>r.status==='rejected').reason.message,/HUB_MAINTENANCE_REPLAY/);
  assert.equal((await otherIssuer.status('manager',branchId)).suspensionReceived,true);
  assert.equal((await issuer.revoke('manager',input)).deliveryPending,false);
  assert.equal((await admin.query("SELECT count(*) n FROM premier_hub_registry.audit WHERE action='hub-suspension-received'")).rows[0].n,'1');
 });

 await t.test('first link approval is branch-authorized and one-use across PostgreSQL instances',async()=>{
  const k=keys(),code=crypto.randomBytes(24).toString('base64url'),origin='https://pilot.example.test';
  const make=operation=>signLink({operation,origin,code,privateKey:k.privateKey,issuedAt:clock});
  const first=make('begin');assert.equal((await issuer.linkDevice(first)).state,'pending');
  await assert.rejects(otherIssuer.linkDevice(first),/HUB_LINK_ALREADY_STARTED/);
  const body={branchId:'branch_002',code,origin};
  await assert.rejects(issuer.inspectLink('manager',body),/PILOT_ACCESS_DENIED/);
  const inspected=await otherIssuer.inspectLink('other',body);
  const approved={...body,fingerprint:inspected.fingerprint};
  const outcomes=await Promise.allSettled([issuer.approveLink('other',approved),otherIssuer.approveLink('other',approved)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.match(outcomes.find(r=>r.status==='rejected').reason.message,/HUB_LINK_ALREADY_USED/);
  const poll=make('poll'),result=await issuer.linkDevice(poll);
  assert.equal(result.state,'approved');assert.equal(claim(result.enrollment).branchId,'branch_002');
  await assert.rejects(otherIssuer.linkDevice(poll),/HUB_LINK_REPLAY/);
  clock+=4000;assert.deepEqual(await otherIssuer.linkDevice(make('poll')),result);
  assert.equal((await issuer.status('other','branch_002')).hubId,result.hubId);
  await assert.rejects(pool.query('DELETE FROM premier_hub_registry.hub_link_approvals'),/permission denied/);
  await assert.rejects(pool.query('UPDATE premier_hub_registry.hub_suspension_receipts SET at_ms=0'),/permission denied/);
 });

});
