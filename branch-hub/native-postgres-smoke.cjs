'use strict';
// Windows CI Electron main-process acceptance. No packaged runtime, no real
// customer data, no production endpoint. Two PostgreSQL databases are cloned
// from the actual Premier canonical migrations on an isolated native cluster.
const {app,safeStorage}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{Client}=require('pg');
const {createNativePostgresRuntime}=require('./native-postgres-runtime.cjs');
const {createProtectedHubStore,createWindowsProtector}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {createPilotIssuer}=require('./control-plane/issuer.cjs');
const {createPilotApi}=require('./control-plane/pilot-api.cjs');
const {requestLink}=require('./desktop-link.cjs');
const {requestMaintenance}=require('./desktop-maintenance.cjs');
const [phase,root]=process.argv.slice(-2),repo=path.resolve(__dirname,'..'),userData=path.join(root,'hub-profile');
const runtimeRoot=process.env.PREMIER_CI_NATIVE_RUNTIME,manifestHash=process.env.PREMIER_CI_NATIVE_PIN,nodeExe=process.env.PREMIER_CI_NODE;
if(process.platform!=='win32'||process.env.CI!=='true'||!path.isAbsolute(root)||!path.isAbsolute(runtimeRoot||'')||!path.isAbsolute(nodeExe||'')||!['create','reopen','stopped'].includes(phase))throw Error('NATIVE_WINDOWS_SMOKE_SCOPE_REQUIRED');
fs.mkdirSync(userData,{recursive:true});app.setPath('userData',userData);
const ORIGIN='https://pilot.example.test',manager='ci.native.manager.jwt';
const scopeFile=path.join(root,'scope.json'),keyFile=path.join(root,'issuer.dpapi');
let runtime,native,issuer,secret='';
function localUrl(options,database){
 const u=new URL('postgresql://127.0.0.1');u.port=String(options.port);u.username=options.user;u.password=options.password;u.pathname='/'+database;return u.toString();
}
function subrun(args,env){
 const result=spawnSync(nodeExe,args,{cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:480000,maxBuffer:8*1024*1024});
 if(result.status!==0||result.error){
  const output=(String(result.stdout||'')+'\n'+String(result.stderr||'')).replaceAll(secret||'__NEVER__','[redacted]').replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi,'[local-connection]');
  console.error(output.slice(-4500));throw Error('NATIVE_WINDOWS_SQL_CHECK_FAILED');
 }
}
async function databaseQuery(options,database,fn){
 const db=new Client({...options,database,connectionTimeoutMillis:5000});db.on('error',()=>{});
 await db.connect();
 try{return await fn(db);}finally{await db.end().catch(()=>{});}
}
app.whenReady().then(async()=>{
 const protector=createWindowsProtector(safeStorage);
 const scope=phase==='create'?{organizationId:crypto.randomUUID(),branchId:crypto.randomUUID(),userId:crypto.randomUUID()}:JSON.parse(fs.readFileSync(scopeFile,'utf8'));
 let key;
 if(phase==='create'){
  fs.writeFileSync(scopeFile,JSON.stringify(scope),{flag:'wx'});
  key=crypto.generateKeyPairSync('ed25519').privateKey;
  fs.writeFileSync(keyFile,protector.encrypt(key.export({format:'pem',type:'pkcs8'}).toString()),{flag:'wx'});
 }else key=crypto.createPrivateKey(protector.decrypt(fs.readFileSync(keyFile)));
 const store=createProtectedHubStore({userData,protector});
 issuer=createPilotIssuer({registryPath:path.join(root,'issuer.sqlite'),signingKey:key,
  authorizeOnline:async(session,branchId)=>session===manager&&branchId===scope.branchId?{...scope,pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}:null});
 const api=createPilotApi({enabled:true,linkEnabled:true,maintenanceEnabled:true,origin:ORIGIN,issuer});
 const fetchImpl=(url,options)=>api(new Request(url,options));
 if(phase==='create'){
  const pin=crypto.createHash('sha256').update(crypto.createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');
  const pending=store.prepareOnlineLink(ORIGIN,pin);
  assert.equal((await requestLink(store.onlineLinkProof('begin'),{fetchImpl})).kind,'pending');
  const approval={branchId:scope.branchId,code:pending.code,origin:ORIGIN};
  const inspected=await issuer.inspectLink(manager,approval);assert.equal(inspected.fingerprint,pending.fingerprint);
  await issuer.approveLink(manager,{...approval,fingerprint:pending.fingerprint});
  const response=await requestLink(store.onlineLinkProof('poll'),{fetchImpl});assert.equal(response.kind,'approved');
  store.installOnlineLink(response.value);
 }
 const createNativeDatabase=({identity,isAuthorized})=>{
  const db=createNativePostgresRuntime({runtimeRoot,manifestHash,userData,scope:identity,protector,isAuthorized});
  if(isAuthorized())native=db;
  return {async start(){try{return await db.start();}catch(e){console.error('Native database start: '+e.message);throw e;}},async stop(){return db.stop();}};
 };
 runtime=createDesktopRuntime({store,userData,port:0,createNativeDatabase});
 const started=await runtime.start();
 if(phase==='stopped'){
  assert.equal(started.kind,'blocked');assert.equal(started.code,'HUB_CENTRALLY_SUSPENDED');
  assert.equal(store.describe().suspended,true);
  assert.ok(fs.existsSync(path.join(userData,'native-postgres','cluster','PG_VERSION')));
  await runtime.stop();issuer.close();console.log('Stopped identity remained fenced; database retained');app.exit(0);return;
 }
 assert.equal(started.kind,'running',JSON.stringify(started));assert.equal(started.nativeDatabase,'running');
 const options=native.connectionOptions();secret=options.password;
 const protectedFile=path.join(userData,'native-postgres','identity.dpapi');
 assert.equal(fs.readFileSync(protectedFile).includes(Buffer.from(secret)),false);
 const identityHash=crypto.createHash('sha256').update(fs.readFileSync(protectedFile)).digest('hex');
 if(phase==='create'){
  await databaseQuery(options,'postgres',db=>db.query('CREATE DATABASE premier_local_posting_lab'));
  const env={...process.env,CI:'true',SUPABASE_DB_URL:localUrl(options,'premier_local_posting_lab'),PREMIER_CI_POSTING_ACTOR:JSON.stringify(scope)};
  for(const args of [
   ['--file','supabase/ci/stub_auth.sql'],['--dir','supabase/migrations','--ci-replay'],
   ['--file','scripts/db/candidates/premier_ready_product_batch_cogs_NOT_FOR_PRODUCTION.sql'],
   ['--file','supabase/ci/disable_subscription_guard.sql'],['--file','supabase/ci/seed_raw_material_branch.sql'],['--file','supabase/ci/permission_first_role_fixture.sql']
  ])subrun(['scripts/db/apply-migration.js',...args],env);
  console.log('Canonical migrations applied to the private Windows PostgreSQL cluster');
  await databaseQuery(options,'postgres',db=>db.query('CREATE DATABASE premier_central_posting_lab TEMPLATE premier_local_posting_lab'));
  subrun(['--test','scripts/local-hub/posting-lab/native.integration.cjs'],env);
  console.log('Native Windows sales, payment, stock and two-database reconciliation passed');
  fs.writeFileSync(path.join(root,'native-reference.json'),JSON.stringify({identityHash,port:options.port}),{flag:'wx'});
  const client=new Client({...options,database:'premier_local_posting_lab'});client.on('error',()=>{});
  await client.connect();
  await client.query('CREATE TABLE local_posting_lab.crash_probe(id integer primary key); INSERT INTO local_posting_lab.crash_probe VALUES(1)');
  await client.query('BEGIN; INSERT INTO local_posting_lab.crash_probe VALUES(2)');
  // CI-only abrupt database shutdown simulates loss of power between commits.
  // Never use immediate stop in the shipped runtime.
  const result=spawnSync(path.join(runtimeRoot,'bin','pg_ctl.exe'),['-D',path.join(userData,'native-postgres','cluster'),'-m','immediate','-w','-t','60','stop'],{windowsHide:true,encoding:'utf8',timeout:90000});
  assert.equal(result.status,0,'CI immediate-stop failed');
  await client.end().catch(()=>{});
  issuer.close();
  // Intentionally skip orderly hub close: the next Electron process must
  // recover the same encrypted identity and PostgreSQL cluster.
  console.log('Simulated abrupt loss after committed and uncommitted writes');app.exit(0);return;
 }
 const prior=JSON.parse(fs.readFileSync(path.join(root,'native-reference.json'),'utf8'));
 assert.equal(identityHash,prior.identityHash);assert.equal(options.port,prior.port);
 await databaseQuery(options,'premier_local_posting_lab',async db=>{
  assert.deepEqual((await db.query('SELECT id FROM local_posting_lab.crash_probe ORDER BY id')).rows,[{id:1}]);
  const result=(await db.query('select count(*)::int n,count(acknowledged_at)::int acknowledged from local_posting_lab.outbox where branch_id=$1',[scope.branchId])).rows[0];
  assert.deepEqual(result,{n:4,acknowledged:3});
 });
 const wrong=createNativePostgresRuntime({runtimeRoot,manifestHash,userData,scope:{...store.load(),branchId:crypto.randomUUID()},protector,isAuthorized:()=>true});
 await assert.rejects(wrong.start(),/NATIVE_PG_IDENTITY_MISMATCH/);
 await issuer.revoke(manager,{branchId:scope.branchId,kind:'hub',targetId:store.load().hubId});
 const stop=await requestMaintenance(store.maintenanceRequest(),{fetchImpl});
 assert.equal(stop.kind,'received');assert.equal((await runtime.applyAuthority(stop.value)).code,'HUB_CENTRALLY_SUSPENDED');
 const ack=await runtime.prepareSuspensionAck();assert.equal((await requestMaintenance(ack,{fetchImpl})).value.acknowledged,true);
 assert.throws(()=>native.connectionOptions(),/NATIVE_PG_AUTHORITY_REQUIRED/);
 await assert.rejects(databaseQuery(options,'postgres',async()=>{}));
 assert.ok(fs.existsSync(path.join(userData,'native-postgres','cluster','PG_VERSION')));
 await runtime.stop();issuer.close();
 console.log('Recovered committed native data, rolled back uncommitted write, then stopped and retained branch data');
 app.exit(0);
}).catch(async e=>{
 // Errors from SQL subprocesses are redacted above; never log connection options.
 console.error(String(e?.message||'NATIVE_WINDOWS_SMOKE_FAILED').replaceAll(secret||'__NEVER__','[redacted]').slice(0,1500));
 try{await runtime?.stop();}catch{}try{issuer?.close();}catch{}app.exit(1);
});
