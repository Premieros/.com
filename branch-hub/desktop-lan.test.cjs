'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
function lab(t){
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'desktop-lan-'));t.after(()=>fs.rmSync(userData,{recursive:true,force:true}));
 const localUiDir=path.join(userData,'ui');fs.mkdirSync(localUiDir);
 let suspended=false,now=Date.now(),grant={organizationId:'pilot-513-lan-org',branchId:'pilot-513-lan-fresh',hubId:'pilot-lan-hub',expiresAt:now+60000};
 const history=[];
 const store={load(){if(suspended)throw Error('HUB_CENTRALLY_SUSPENDED');return {...grant};},validateEnrollment(){},installEnrollment(){grant={...grant,expiresAt:now+60000};},
  validateSuspension(){},installSuspension(){suspended=true;},describe(){return {suspended};},suspensionAckRequest(){return 'confirmed-stop';}};
 const makeHub=()=>({listen:async()=>({port:1234}),close:async()=>history.push('loopback-close')});
 const lanStore={get:async(g,address)=>{assert.equal(g.branchId,'pilot-513-lan-fresh');assert.equal(address,'192.168.1.4');return {root:'public-only',pfx:Buffer.from('test-key')};}};
 const makeLan=opts=>{const item={opts,closed:false};history.push(item);return {listen:async()=>{assert.equal(opts.isAuthorized(),true);return {url:'https://192.168.1.4:3848/'};},close:async()=>{item.closed=true;}}};
 const runtime=()=>createDesktopRuntime({store,userData,localUiDir,makeHub,lanStore,makeLan,now:()=>now});
 return {runtime,history,advance:ms=>{now+=ms;}};
}
test('LAN is explicit, refresh preserves scope, suspension fences both listeners, restart cannot reopen',async t=>{
 const x=lab(t),r=x.runtime();
 t.after(()=>r.stop());
 await assert.rejects(r.enableLan('192.168.1.4'),/LAN_AUTHORITY_REQUIRED/);
 assert.equal((await r.start()).lan,undefined);
 assert.equal((await r.enableLan('192.168.1.4')).lan.url,'https://192.168.1.4:3848/');
 const first=x.history.find(i=>i.opts);
 assert.equal(r.publicLanCertificate(),'public-only');assert.equal(first.opts.isAuthorized(),true);
 assert.ok((await r.applyAuthority({renew:true})).lan);
 assert.equal(first.opts.isAuthorized(),false);assert.equal(first.closed,true);
 const next=x.history.filter(i=>i.opts).at(-1);
 assert.equal(next.opts.isAuthorized(),true);
 x.advance(61000);assert.equal(next.opts.isAuthorized(),false);
 assert.equal((await r.applyAuthority({suspension:'signed'})).code,'HUB_CENTRALLY_SUSPENDED');
 assert.equal(next.closed,true);assert.equal(await r.prepareSuspensionAck(),'confirmed-stop');
 assert.throws(()=>r.publicLanCertificate(),/LAN_AUTHORITY_REQUIRED/);
 const reopened=x.runtime();assert.equal((await reopened.start()).code,'HUB_CENTRALLY_SUSPENDED');
 await assert.rejects(reopened.enableLan('192.168.1.4'),/LAN_AUTHORITY_REQUIRED/);
});
test('explicit stop and process restart require fresh opt-in',async t=>{
 const x=lab(t),r=x.runtime();t.after(()=>r.stop());
 await r.start();await r.enableLan('192.168.1.4');
 const first=x.history.find(i=>i.opts);
 await r.disableLan();assert.equal(first.closed,true);assert.throws(()=>r.publicLanCertificate(),/LAN_AUTHORITY_REQUIRED/);
 await r.enableLan('192.168.1.4');await r.stop();assert.equal((await x.runtime().start()).lan,undefined);
});
