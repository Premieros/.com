'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createPilotIssuer,challengeBytes}=require('./issuer.cjs');
const {createPremierPilotAuthority}=require('./premier-authority.cjs');
const {createHub}=require('../server.cjs');
const {validateHubBootstrap}=require('../hub-security.cjs');

const base=Date.parse('2026-12-20T12:00:00Z'),HOUR=3600000;
const branchId='branch_001',organizationId='org_001';
const keys=()=>crypto.generateKeyPairSync('ed25519');
const deviceKeys=()=>crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const spki=key=>key.export({format:'der',type:'spki'}).toString('base64url');
const proof=(challenge,key)=>crypto.sign(challenge.kind==='hub'?null:'sha256',challengeBytes(challenge),
  challenge.kind==='hub'?key:{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
const claims=envelope=>JSON.parse(Buffer.from(envelope.split('.')[0],'base64url'));
async function approve(issuer,admin,branch,request) {
  assert.equal(request.pending,true);
  return issuer.decidePairing(admin,{branchId:branch,requestId:request.requestId,fingerprint:request.fingerprint,decision:'approve'});
}
async function submit(issuer,session,kind,key,branch=branchId) {
  const c=await issuer.begin(session,{kind,branchId:branch,publicKey:spki(key.publicKey)});
  return issuer.complete(session,{challengeId:c.id,proof:proof(c,key.privateKey)});
}
function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'premier-issuer-'));
  let clock=base,issuer,closed=false;
  const central=keys(),hubKeys=keys();
  const actorMap=new Map([
    ['admin',{branchId,organizationId,userId:'manager_001',canManage:true,pilotEnabled:true,permissions:['hub.integrity.read']}],
    ['cashier',{branchId,organizationId,userId:'cashier_001',canManage:false,pilotEnabled:true,permissions:['hub.receipts.read','hub.receipts.write']}],
    ['other',{branchId:'branch_002',organizationId:'org_002',userId:'manager_002',canManage:true,pilotEnabled:true,permissions:['hub.integrity.read']}]
  ]);
  const opts={registryPath:path.join(dir,'central-test.sqlite'),signingKey:central.privateKey,now:()=>clock,
    authorizeOnline:async(session,requested)=>{const a=actorMap.get(session);return a?.branchId===requested?a:null;}};
  issuer=createPilotIssuer(opts);
  t.after(()=>{if(!closed)issuer.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,central,hubKeys,actorMap,opts,get issuer(){return issuer;},now:()=>clock,advance:ms=>{clock+=ms;},
    restart(){issuer.close();closed=true;issuer=createPilotIssuer(opts);closed=false;},
    async enroll(kind,key,session=kind==='hub'?'admin':'cashier',branch=branchId){
      const result=await submit(issuer,session,kind,key,branch);
      if(!result.pending)return result;
      await approve(issuer,branch===branchId?'admin':'other',branch,result);
      return submit(issuer,session,kind,key,branch);
    }
  };
}

test('issuer requires pilot and online management; actor and org are never caller fields',async t=>{
  const s=setup(t),request={kind:'hub',branchId,publicKey:spki(s.hubKeys.publicKey)};
  await assert.rejects(s.issuer.begin('anonymous',request),/PILOT_ACCESS_DENIED/);
  await assert.rejects(s.issuer.begin('cashier',request),/PILOT_ACCESS_DENIED/);
  await assert.rejects(s.issuer.begin('other',request),/PILOT_ACCESS_DENIED/);
  await assert.rejects(s.issuer.begin('admin',{...request,organizationId:'org_999'}),/INVALID_ENROLLMENT_REQUEST/);
  s.actorMap.get('admin').pilotEnabled=false;
  await assert.rejects(s.issuer.begin('admin',request),/PILOT_ACCESS_DENIED/);
  assert.equal(s.actorMap.get('admin').pilotEnabled,false);
});
test('proof must match key, challenge, same actor and current authority; challenge one-use after restart',async t=>{
  const s=setup(t),r={kind:'hub',branchId,publicKey:spki(s.hubKeys.publicKey)};
  const ch=await s.issuer.begin('admin',r);
  const wrong=proof(ch,keys().privateKey);
  await assert.rejects(s.issuer.complete('admin',{challengeId:ch.id,proof:wrong}),/ENROLLMENT_PROOF_INVALID/);
  s.actorMap.set('admin2',{...s.actorMap.get('admin'),userId:'manager_002'});
  const input={challengeId:ch.id,proof:proof(ch,s.hubKeys.privateKey)};
  await assert.rejects(s.issuer.complete('admin2',input),/ENROLLMENT_ACTOR_MISMATCH/);
  s.actorMap.get('admin').canManage=false;
  await assert.rejects(s.issuer.complete('admin',input),/PILOT_ACCESS_DENIED/);
  s.actorMap.get('admin').canManage=true;
  await s.issuer.complete('admin',input);
  s.restart();
  await assert.rejects(s.issuer.complete('admin',input),/ENROLLMENT_CHALLENGE_UNKNOWN/);
});
test('expired or changed challenge cannot produce signed enrollment',async t=>{
  const s=setup(t),ch=await s.issuer.begin('admin',{kind:'hub',branchId,publicKey:spki(s.hubKeys.publicKey)});
  await assert.rejects(s.issuer.complete('admin',{challengeId:ch.id,proof:proof({...ch,branchId:'branch_002'},s.hubKeys.privateKey)}),/ENROLLMENT_PROOF_INVALID/);
  s.advance(120000);
  await assert.rejects(s.issuer.complete('admin',{challengeId:ch.id,proof:proof(ch,s.hubKeys.privateKey)}),/ENROLLMENT_CHALLENGE_EXPIRED_OR_USED/);
  assert.deepEqual(await s.issuer.status('admin',branchId),{registered:false});
});
test('single hub per branch and unique hub key across branches, even after lease expiry or restart',async t=>{
  const s=setup(t),one=await s.enroll('hub',s.hubKeys);
  s.advance(25*HOUR);s.restart();
  await assert.rejects(s.enroll('hub',keys()),/HUB_REPLACEMENT_REQUIRES_REVIEW/);
  await assert.rejects(s.enroll('hub',s.hubKeys,'other','branch_002'),/HUB_KEY_ALREADY_BOUND/);
  const two=await s.enroll('hub',s.hubKeys);
  assert.equal(one.hubId,two.hubId);assert.equal(one.epoch,two.epoch);
  assert.equal(claims(two.revocations).sequence,2);
  assert.equal((await s.issuer.status('admin',branchId)).registeredBy,'manager_001');
});
test('central issued envelopes verify on local hub and Web Crypto device serves real authenticated draft route',async t=>{
  const s=setup(t),{createDeviceIdentity,signDeviceEnrollmentChallenge,createLocalHubClient}=await import('../client-proof.mjs');
  const h=await s.enroll('hub',s.hubKeys);
  const identity=await createDeviceIdentity(crypto.webcrypto);
  const challenge=await s.issuer.begin('cashier',{kind:'device',branchId,publicKey:identity.publicKeySpki});
  const expected={branchId,organizationId,userId:'cashier_001'};
  await assert.rejects(signDeviceEnrollmentChallenge(identity,challenge,{...expected,branchId:'branch_002'},crypto.webcrypto,s.now),/DEVICE_ENROLLMENT_CHALLENGE_MISMATCH/);
  const signature=await signDeviceEnrollmentChallenge(identity,challenge,expected,crypto.webcrypto,s.now);
  const request=await s.issuer.complete('cashier',{challengeId:challenge.id,proof:signature});
  await approve(s.issuer,'admin',branchId,request);
  const next=await s.issuer.begin('cashier',{kind:'device',branchId,publicKey:identity.publicKeySpki});
  const d=await s.issuer.complete('cashier',{challengeId:next.id,proof:await signDeviceEnrollmentChallenge(identity,next,expected,crypto.webcrypto,s.now)});
  assert.equal(claims(d.grant).userId,'cashier_001');
  assert.deepEqual(claims(d.grant).permissions,['hub.receipts.read','hub.receipts.write']);
  const security={trustedPublicKey:s.central.publicKey,hubPrivateKey:s.hubKeys.privateKey,enrollment:h.enrollment,revocations:h.revocations,now:s.now};
  const config={dataDir:path.join(s.dir,'local'),host:'127.0.0.1',port:0,branchId,organizationId,security};
  let local=createHub(config);
  try {
    let {port}=await local.listen();
    const client=()=>createLocalHubClient({origin:'http://127.0.0.1:'+port,grant:d.grant,privateKey:identity.privateKey,
      webCrypto:crypto.webcrypto,now:s.now,allowLoopbackHttp:true});
    assert.equal((await client().request('GET','/api/v1/receipts')).status,200);
    assert.equal((await client().request('GET','/api/v1/jobs')).status,403);
    const payload={branchId,organizationId,deviceId:d.deviceId,idempotencyKey:'central-issued-test-001',
      totalMinor:100,currency:'EGP',receipt:{description:'synthetic only'}};
    const first=await client().request('POST','/api/v1/receipts',payload);assert.equal(first.status,201);
    assert.equal(local.db.prepare('SELECT created_by_user_id FROM local_receipts').get().created_by_user_id,'cashier_001');
    const revoked=await s.issuer.revoke('admin',{branchId,kind:'device',targetId:d.deviceId});
    await local.close();local=null;
    local=createHub({...config,security:{...security,revocations:revoked.revocations}});({port}=await local.listen());
    const denied=await client().request('GET','/api/v1/receipts');
    assert.equal(denied.status,403);assert.equal(denied.data.error,'OFFLINE_GRANT_REVOKED');
    assert.equal(local.db.prepare('SELECT count(*) n FROM local_receipts').get().n,1);
  }finally{if(local)await local.close();}
});
test('grant permissions rechecked at completion, client may not request arbitrary permissions',async t=>{
  const s=setup(t);await s.enroll('hub',s.hubKeys);const dev=deviceKeys();
  const input={kind:'device',branchId,publicKey:spki(dev.publicKey)};
  await assert.rejects(s.issuer.begin('cashier',{...input,permissions:['hub.integrity.read']}),/INVALID_ENROLLMENT_REQUEST/);
  await approve(s.issuer,'admin',branchId,await submit(s.issuer,'cashier','device',dev));
  const c=await s.issuer.begin('cashier',input);
  s.actorMap.get('cashier').permissions=['hub.receipts.read'];
  const d=await s.issuer.complete('cashier',{challengeId:c.id,proof:proof(c,dev.privateKey)});
  assert.deepEqual(claims(d.grant).permissions,['hub.receipts.read']);
});
test('registered device bound to user/branch; renewal preserves ID; revoked device cannot enroll again',async t=>{
  const s=setup(t);await s.enroll('hub',s.hubKeys);await s.enroll('hub',keys(),'other','branch_002');
  const dev=deviceKeys(),one=await s.enroll('device',dev),two=await s.enroll('device',dev);
  assert.equal(one.deviceId,two.deviceId);assert.notEqual(one.grantId,two.grantId);
  await assert.rejects(s.enroll('device',dev,'admin'),/DEVICE_KEY_ALREADY_BOUND_OR_REVOKED/);
  await assert.rejects(s.enroll('device',dev,'other','branch_002'),/DEVICE_KEY_ALREADY_BOUND_OR_REVOKED/);
  await assert.rejects(s.issuer.revoke('other',{branchId:'branch_002',kind:'device',targetId:one.deviceId}),/DEVICE_NOT_REGISTERED/);
  await s.issuer.revoke('admin',{branchId,kind:'device',targetId:one.deviceId});s.restart();
  await assert.rejects(s.enroll('device',dev),/DEVICE_KEY_ALREADY_BOUND_OR_REVOKED/);
});
test('user revocation persists after expiry and prevents fresh device grants',async t=>{
  const s=setup(t);await s.enroll('hub',s.hubKeys);
  await s.enroll('device',deviceKeys());s.advance(25*HOUR);
  const result=await s.issuer.revoke('admin',{branchId,kind:'user',targetId:'cashier_001'});
  assert.equal(result.revocations,null);
  await assert.rejects(s.enroll('device',deviceKeys()),/HUB_LEASE_EXPIRED/);
  s.restart();const renewed=await s.enroll('hub',s.hubKeys);
  assert.deepEqual(claims(renewed.revocations).userIds,['cashier_001']);
  await assert.rejects(s.enroll('device',deviceKeys()),/PILOT_ACCESS_DENIED/);
});
test('renewed snapshot advances across restart and caps offline lease, no old central key or clock allowed',async t=>{
  const s=setup(t),h=await s.enroll('hub',s.hubKeys);
  s.advance(20*HOUR);s.restart();const rev=await s.issuer.refreshRevocations('admin',branchId);
  assert.equal(claims(rev).sequence,2);
  assert.equal(claims(rev).expiresAt,claims(h.enrollment).expiresAt);
  const d=await s.enroll('device',deviceKeys());assert.equal(d.expiresAt,claims(h.enrollment).expiresAt);
  validateHubBootstrap({trustedPublicKey:s.central.publicKey,hubPrivateKey:s.hubKeys.privateKey,
    enrollment:h.enrollment,revocations:rev,now:s.now},{organizationId,branchId});
  assert.throws(()=>createPilotIssuer({...s.opts,signingKey:keys().privateKey}),/ISSUER_KEY_CHANGE_REQUIRES_REVIEW/);
  s.advance(-1);await assert.rejects(s.issuer.status('admin',branchId),/ISSUER_CLOCK_ROLLBACK/);
});

const orgUuid='72bb9ac0-8766-4d5f-8a09-b0f3c190e2f3',branchUuid='c6366ed8-87f1-4218-b2fa-cfc1154a62a1',
 userUuid='8183e313-0fcd-4e43-8587-5b23271320f5',token='header.payload.signature';
function authSetup(overrides={}){
  const calls=[];
  const cfg={supabaseOrigin:'https://test-project.supabase.co',anonKey:'lab-anon',
    pilotBranches:[{branchId:branchUuid,organizationId:orgUuid}],fetchImpl:async(url,init)=>{
      calls.push({url,init});
      const data=url.includes('/auth/v1/user')?{id:userUuid}:url.includes('/rpc/')?
        {authorized:true,branchId:branchUuid}:[{id:branchUuid,organization_id:orgUuid,is_active:true}];
      return overrides.fetchResponse?.(url,init)??new Response(JSON.stringify(data),{status:200});
    }};
  return {authorize:createPremierPilotAuthority(cfg),calls};
}
test('Premier bridge uses verified online identity and existing branch manage RPC, never gives write capability',async()=>{
  const {authorize,calls}=authSetup();
  assert.equal(await authorize(token,'other'),null);assert.equal(calls.length,0);
  const a=await authorize(token,branchUuid);assert.equal(a.userId,userUuid);assert.equal(a.organizationId,orgUuid);
  assert.equal(calls.length,3);
  assert.ok(calls.every(c=>c.init.headers.authorization==='Bearer '+token&&c.init.redirect==='error'));
  assert.deepEqual(JSON.parse(calls[2].init.body),{p_branch_id:branchUuid,p_station:'cashier',p_manage:true});
  assert.ok(a.permissions.every(p=>p.endsWith('.read')));
});
test('Premier bridge fails closed for unauthorized, cross-organization, inactive or unavailable responses',async()=>{
  const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
  for(const overrides of [
    {fetchResponse:url=>url.includes('/auth/')?response({},401):undefined},
    {fetchResponse:url=>url.includes('/branches?')?response([{id:branchUuid,organization_id:'different',is_active:true}]):undefined},
    {fetchResponse:url=>url.includes('/branches?')?response([{id:branchUuid,organization_id:orgUuid,is_active:false}]):undefined},
    {fetchResponse:url=>url.includes('/rpc/')?response({},403):undefined},
    {fetchResponse:url=>url.includes('/rpc/')?response({authorized:true,branchId:'different'}):undefined}
  ]) assert.equal(await authSetup(overrides).authorize(token,branchUuid),null);
  await assert.rejects(authSetup({fetchResponse:()=>response({},503)}).authorize(token,branchUuid),/PREMIER_AUTHORITY_UNAVAILABLE/);
});

test('competing first hub registrations from two central connections commit only one identity',async t=>{
  const s=setup(t),second=createPilotIssuer(s.opts);
  try {
    const other=keys();
    await approve(s.issuer,'admin',branchId,await submit(s.issuer,'admin','hub',s.hubKeys));
    await approve(second,'admin',branchId,await submit(second,'admin','hub',other));
    const c1=await s.issuer.begin('admin',{kind:'hub',branchId,publicKey:spki(s.hubKeys.publicKey)});
    const c2=await second.begin('admin',{kind:'hub',branchId,publicKey:spki(other.publicKey)});
    const results=await Promise.allSettled([
      s.issuer.complete('admin',{challengeId:c1.id,proof:proof(c1,s.hubKeys.privateKey)}),
      second.complete('admin',{challengeId:c2.id,proof:proof(c2,other.privateKey)})
    ]);
    const winners=results.filter(r=>r.status==='fulfilled'),losers=results.filter(r=>r.status==='rejected');
    assert.equal(winners.length,1);assert.equal(losers.length,1);
    assert.match(losers[0].reason.message,/HUB_REPLACEMENT_REQUIRES_REVIEW/);
    assert.equal((await s.issuer.status('admin',branchId)).hubId,winners[0].value.hubId);
  } finally { second.close(); }
});
test('control plane is excluded from the Electron client packaging manifest',()=>{
  const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../electron-builder.json'),'utf8'));
  assert.ok(Array.isArray(config.files));
  assert.ok(config.files.every(file=>typeof file==='string'&&!file.includes('*')&&!file.includes('control-plane')));
});

test('pairing requires explicit scoped approval and fresh proof; manager cannot issue by clicking approve',async t=>{
  const s=setup(t);
  const pending=await submit(s.issuer,'admin','hub',s.hubKeys);
  assert.equal(pending.pending,true);assert.equal(pending.enrollment,undefined);
  assert.deepEqual(await s.issuer.status('admin',branchId),{registered:false});
  assert.deepEqual(await s.issuer.listPairings('other','branch_002'),[]);
  const decision={branchId,requestId:pending.requestId,fingerprint:pending.fingerprint,decision:'approve'};
  await assert.rejects(s.issuer.decidePairing('cashier',decision),/PILOT_ACCESS_DENIED/);
  await assert.rejects(s.issuer.decidePairing('other',{...decision,branchId:'branch_002'}),/PAIRING_UNKNOWN_EXPIRED_OR_MISMATCH/);
  await assert.rejects(s.issuer.decidePairing('admin',{...decision,fingerprint:'0'.repeat(64)}),/PAIRING_UNKNOWN_EXPIRED_OR_MISMATCH/);
  assert.equal((await submit(s.issuer,'admin','hub',s.hubKeys)).requestId,pending.requestId);
  s.restart();const approved=await s.issuer.decidePairing('admin',decision);
  assert.deepEqual(approved,{requestId:pending.requestId,state:'approved'});
  assert.deepEqual(await s.issuer.status('admin',branchId),{registered:false});
  await assert.rejects(s.issuer.decidePairing('admin',decision),/PAIRING_ALREADY_DECIDED/);
  const registered=await submit(s.issuer,'admin','hub',s.hubKeys);
  assert.ok(registered.enrollment);
  assert.deepEqual(await s.issuer.listPairings('admin',branchId),[]);
});
test('denied or expired pairing cannot yield a grant; new key requires separate decision',async t=>{
  const s=setup(t);await s.enroll('hub',s.hubKeys);
  const dev=deviceKeys(),pending=await submit(s.issuer,'cashier','device',dev);
  await s.issuer.decidePairing('admin',{branchId,requestId:pending.requestId,fingerprint:pending.fingerprint,decision:'deny'});
  await assert.rejects(submit(s.issuer,'cashier','device',dev),/PAIRING_DENIED/);
  const other=deviceKeys(),r=await submit(s.issuer,'cashier','device',other);
  await approve(s.issuer,'admin',branchId,r);
  s.advance(15*60000);
  const expired=await submit(s.issuer,'cashier','device',other);
  assert.equal(expired.pending,true);assert.notEqual(expired.requestId,r.requestId);
  assert.equal((await s.issuer.status('admin',branchId)).devices.length,0);
});
test('approved pairing cannot be consumed after current user authority is removed',async t=>{
  const s=setup(t);await s.enroll('hub',s.hubKeys);
  const dev=deviceKeys(),pending=await submit(s.issuer,'cashier','device',dev);
  await approve(s.issuer,'admin',branchId,pending);
  s.actorMap.get('cashier').pilotEnabled=false;
  await assert.rejects(submit(s.issuer,'cashier','device',dev),/PILOT_ACCESS_DENIED/);
  assert.equal((await s.issuer.status('admin',branchId)).devices.length,0);
});
