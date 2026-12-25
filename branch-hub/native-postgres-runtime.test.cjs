'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createRuntimeManifest,verifyRuntime,clusterConfig,HBA,validateState}=require('./native-postgres-runtime.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
test('complete relocatable native manifest; altered DLL/config or unlisted files fail closed',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-manifest-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const part of ['bin','lib','share'])fs.mkdirSync(path.join(root,part));
 for(const name of ['initdb','pg_ctl','postgres','psql','pg_controldata'])fs.writeFileSync(path.join(root,'bin',name+'.exe'),name);
 fs.writeFileSync(path.join(root,'lib','engine.dll'),'original');fs.writeFileSync(path.join(root,'share','postgres.bki'),'bootstrap');
 const manifest=createRuntimeManifest(root),pin=crypto.createHash('sha256').update(manifest).digest('hex');
 fs.writeFileSync(path.join(root,'runtime-manifest.json'),manifest);
 assert.equal(verifyRuntime(root,pin),true);
 assert.throws(()=>verifyRuntime(root,'0'.repeat(64)),/NATIVE_PG_RUNTIME_INTEGRITY_FAILED/);
 fs.writeFileSync(path.join(root,'lib','engine.dll'),'tampered');assert.throws(()=>verifyRuntime(root,pin),/NATIVE_PG_RUNTIME_INTEGRITY_FAILED/);
 fs.writeFileSync(path.join(root,'lib','engine.dll'),'original');fs.writeFileSync(path.join(root,'bin','extra.dll'),'not in manifest');
 assert.throws(()=>verifyRuntime(root,pin),/NATIVE_PG_RUNTIME_INTEGRITY_FAILED/);
});
test('loopback SCRAM and durable commits, protected state is bound to the exact hub/branch',()=>{
 const scope={organizationId:'lab-org',branchId:'lab-branch',hubId:'lab-hub'};
 const state={format:1,major:17,scope:[scope.organizationId,scope.branchId,scope.hubId],phase:'ready',port:49387,password:'A'.repeat(43),systemId:'1234567890123456789',configHash:'0'.repeat(64)};
 assert.equal(validateState(state,scope),state);assert.throws(()=>validateState(state,{...scope,branchId:'other-branch'}),/NATIVE_PG_IDENTITY_MISMATCH/);
 assert.throws(()=>validateState({...state,configHash:null},scope),/NATIVE_PG_IDENTITY_MISMATCH/);
 assert.match(clusterConfig(state.port),/listen_addresses = '127\.0\.0\.1'/);
 assert.match(clusterConfig(state.port),/fsync = on/);assert.match(clusterConfig(state.port),/synchronous_commit = on/);
 assert.equal(HBA,'host all all 127.0.0.1/32 scram-sha-256\n');
 assert.throws(()=>clusterConfig(0),/NATIVE_PG_PORT_INVALID/);
});
test('main-process lifecycle recovers orphan, starts database before API, fences and stops before suspension acknowledgment',async t=>{
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'native-owner-'));t.after(()=>fs.rmSync(userData,{recursive:true,force:true}));
 let suspended=false,dbRunning=true,everStarted=false;const events=[];
 const grant={organizationId:'lab-org',branchId:'lab-branch',hubId:'lab-hub',expiresAt:Date.now()+60000};
 const store={describe:()=>({...grant,registered:true,suspended}),load(){if(suspended)throw Error('HUB_CENTRALLY_SUSPENDED');return {...grant};},
  validateSuspension(){},installSuspension(){suspended=true;},suspensionAckRequest(){assert.equal(dbRunning,false);return 'ack';}};
 const createNativeDatabase=({identity,isAuthorized})=>{assert.equal(identity.hubId,grant.hubId);return {
  async start(){assert.equal(isAuthorized(),true);assert.equal(dbRunning,false);dbRunning=true;everStarted=true;events.push('db-start');return {kind:'running'};},
  async stop(){assert.equal(isAuthorized(),false);dbRunning=false;events.push('db-stop');return {kind:'stopped'};}
 };};
 const makeHub=()=>({async listen(){assert.equal(dbRunning,true);events.push('api-start');return {port:4444};},async close(){events.push('api-stop');}});
 const r=createDesktopRuntime({userData,store,makeHub,createNativeDatabase});
 const state=await r.start();assert.equal(state.nativeDatabase,'running');assert.ok(everStarted);
 assert.deepEqual(events.slice(0,3),['db-stop','db-start','api-start']);
 assert.equal((await r.applyAuthority({suspension:'proof'})).code,'HUB_CENTRALLY_SUSPENDED');
 assert.deepEqual(events.slice(3,5),['api-stop','db-stop']);
 assert.equal(await r.prepareSuspensionAck(),'ack');
 const reopened=createDesktopRuntime({userData,store,makeHub,createNativeDatabase});
 assert.equal((await reopened.start()).code,'HUB_CENTRALLY_SUSPENDED');assert.equal(dbRunning,false);
});
