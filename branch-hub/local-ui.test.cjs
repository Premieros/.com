'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createHub}=require('./server.cjs');
const {loadLocalUi}=require('./local-ui.cjs');
const {fixture}=require('./local-ui-test-fixture.cjs');

function bundle(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'premier-ui-assets-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'assets'));
 fs.writeFileSync(path.join(root,'local-hub-preview.html'),'<html><script src="/assets/main-a.js"></script></html>');
 fs.writeFileSync(path.join(root,'assets','main-a.js'),'console.log("local")');
 fs.writeFileSync(path.join(root,'assets','main-a.css'),'body { color: black }');
 fs.writeFileSync(path.join(root,'private.json'),'{"secret":"not served"}');
 return root;
}
const req=(port,method,url,headers={})=>new Promise((resolve,reject)=>{
 const r=http.request({host:'127.0.0.1',port,method,path:url,headers},res=>{
  let text='';res.on('data',x=>text+=x);res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,text}));
 });r.on('error',reject);r.end();
});
test('enrolled loopback delivers only packaged screen bytes, with no cloud, upload, frame or worker permission',async t=>{
 const lab=fixture(bundle(t));const hub=createHub(lab.config);
 try{
  const {port}=await hub.listen();
  const page=await req(port,'GET','/');
  assert.equal(page.code,200);assert.match(page.text,/main-a.js/);
  for(const rule of ["connect-src 'none'","form-action 'none'","worker-src 'none'","frame-ancestors 'none'"])
   assert.ok(page.headers['content-security-policy'].includes(rule),rule);
  assert.equal(page.headers['cache-control'],'no-store');
  assert.equal((await req(port,'GET','/assets/main-a.js')).code,200);
  const sameOrigin='http://127.0.0.1:'+port;
  assert.equal((await req(port,'GET','/assets/main-a.js',{origin:sameOrigin})).code,200);
  assert.equal((await req(port,'GET','/assets/main-a.js',{host:'foreign.example'})).code,403);
  assert.equal((await req(port,'GET','/assets/main-a.js',{origin:'https://foreign.example'})).code,403);
  assert.equal((await req(port,'GET','/api/v1/receipts',{origin:sameOrigin})).code,403);
  assert.equal((await req(port,'HEAD','/assets/main-a.css')).text,'');
  for(const url of ['/private.json','/local-hub-preview.html','/assets/../private.json','/assets/%2e%2e/private.json','/assets/main-a.js?other=1','/api/v1/receipts','/sw.js','/api/v1/jobs']){
   const r=await req(port,'GET',url);assert.ok(r.code>=400,url);assert.doesNotMatch(r.text,/not served/);
  }
  assert.ok((await req(port,'POST','/')).code>=400);
  assert.equal((await req(port,'GET','/',{origin:'https://other.example'})).code,403);
  lab.suspend();
  assert.equal((await req(port,'GET','/')).code,403);
  assert.equal((await req(port,'GET','/assets/main-a.js')).code,403);
 }finally{await hub.close();lab.cleanup();}
});
test('preview is disallowed for shared token and LAN even with TLS paths',t=>{
 const lab=fixture(bundle(t));t.after(lab.cleanup);
 assert.throws(()=>createHub({...lab.config,security:null,token:'local-ui-test-token-that-is-long-enough'}),/LOCAL_UI_REQUIRES_SIGNED_LOOPBACK/);
 assert.throws(()=>createHub({...lab.config,host:'0.0.0.0',tlsKey:'test',tlsCert:'test'}),/LOCAL_UI_REQUIRES_SIGNED_LOOPBACK/);
});
test('missing chunks or disallowed assets stop activation',t=>{
 const dir=bundle(t);
 fs.writeFileSync(path.join(dir,'assets','credentials.json'),'not allowed');
 assert.throws(()=>loadLocalUi(dir),/LOCAL_UI_INVALID_ASSET/);
 fs.rmSync(path.join(dir,'assets','credentials.json'));
 fs.rmSync(path.join(dir,'assets','main-a.css'));
 assert.throws(()=>loadLocalUi(dir),/LOCAL_UI_INCOMPLETE/);
});
test('preview does not alter persisted branch records across restart',async t=>{
 const lab=fixture(bundle(t));let hub=createHub(lab.config);
 try{
  const {port}=await hub.listen();
  assert.equal((await req(port,'GET','/')).code,200);
  const original=hub.db.prepare('SELECT * FROM hub_identity').get();
  await hub.close();hub=createHub(lab.config);
  const next=await hub.listen();
  assert.equal((await req(next.port,'GET','/')).code,200);
  assert.deepEqual(hub.db.prepare('SELECT * FROM hub_identity').get(),original);
  for(const table of ['local_receipts','sync_outbox','jobs'])
   assert.equal(hub.db.prepare('SELECT count(*) n FROM '+table).get().n,0);
 }finally{await hub.close();lab.cleanup();}
});

test('installer resources contain exactly the isolated UI build, not issuer code or test keys',()=>{
 const cfg=JSON.parse(fs.readFileSync(path.join(__dirname,'electron-builder.json'),'utf8'));
 assert.deepEqual(cfg.extraResources,[{from:'local-ui',to:'local-ui',filter:['local-hub-preview.html','assets/*']}]);
 assert.ok(cfg.files.includes('local-ui.cjs'));
 assert.ok(cfg.files.every(name=>!name.includes('*')&&!name.includes('control-plane')&&!name.includes('test')));
 assert.ok(!cfg.files.includes('local-lab-issuer.cjs')&&!cfg.files.includes('lab-loopback-fetch.cjs')&&!cfg.files.includes('desktop-simple-lab.cjs')&&!cfg.files.includes('local-lab-onboarding.cjs'));
 const lab=JSON.parse(fs.readFileSync(path.join(__dirname,'electron-builder.local-lab.json'),'utf8'));
 assert.notEqual(lab.appId,cfg.appId);assert.equal(lab.extraMetadata.premierLocalLab,true);
 assert.equal(lab.extraMetadata.main,'desktop-simple-lab.cjs');
 assert.equal(lab.win.artifactName,'PremierOS-Local-Portable.exe');
 assert.ok(lab.files.includes('lab-loopback-fetch.cjs')&&lab.files.includes('local-lab-issuer.cjs')&&lab.files.includes('local-lab-onboarding.cjs'));
 assert.deepEqual(lab.files.filter(name=>name.startsWith('control-plane/')).sort(),['control-plane/issuer.cjs','control-plane/pilot-api.cjs','control-plane/registry.cjs']);
 assert.ok(lab.files.every(name=>!name.includes('*')&&!name.includes('test')));
});
