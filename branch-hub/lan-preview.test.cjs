'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const https=require('node:https');
const {execFileSync}=require('node:child_process');
const {privateIp,network,verifyPilotCertificate,createLanPreview}=require('./lan-preview.cjs');
const inventory=address=>({test:[{family:'IPv4',internal:false,address,netmask:'255.255.255.0'}]});
function fixture(t,address){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lan-https-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const openssl=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
 openssl('req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','7','-subj','/CN=Premier isolated LAN test CA',
  '-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout','ca.key','-out','ca.pem');
 openssl('req','-newkey','rsa:2048','-nodes','-subj','/CN='+address,'-keyout','leaf.key','-out','leaf.csr');
 fs.writeFileSync(path.join(dir,'leaf.ext'),'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:'+address+'\n');
 openssl('x509','-req','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-days','6','-sha256','-extfile','leaf.ext','-out','leaf.pem');
 const read=name=>fs.readFileSync(path.join(dir,name));
 const passphrase='a'.repeat(64);
 openssl('pkcs12','-export','-in','leaf.pem','-inkey','leaf.key','-out','leaf.pfx','-passout','pass:'+passphrase);
 // CA signing key is not used by (or passed to) the listener.
 fs.rmSync(path.join(dir,'ca.key'));
 const uiDir=path.join(dir,'ui');fs.mkdirSync(path.join(uiDir,'assets'),{recursive:true});
 fs.writeFileSync(path.join(uiDir,'local-hub-preview.html'),'<html>Premier isolated preview</html>');
 fs.writeFileSync(path.join(uiDir,'assets','main.js'),'console.log("preview")');
 fs.writeFileSync(path.join(uiDir,'assets','main.css'),'body{color:black}');
 return {uiDir,root:read('ca.pem'),certificate:read('leaf.pem'),privateKey:read('leaf.key'),pfx:read('leaf.pfx'),passphrase,address};
}
test('exact private interface and subnet only',()=>{
 for(const ip of ['0.0.0.0','127.0.0.1','8.8.8.8','169.254.1.2','172.32.0.1','::1'])assert.equal(privateIp(ip),false,ip);
 for(const ip of ['192.168.1.4','172.16.0.1','172.31.0.1','10.4.5.6'])assert.equal(privateIp(ip),true,ip);
 const n=network('192.168.1.4',inventory('192.168.1.4'));
 assert.equal(n.contains('192.168.1.8'),true);
 assert.equal(n.contains('::ffff:192.168.1.8'),true);
 for(const ip of ['192.168.2.8','8.8.8.8','192.168.1.0','192.168.1.255'])assert.equal(n.contains(ip),false);
 assert.throws(()=>network('192.168.1.4',inventory('192.168.1.9')),/LAN_INTERFACE_NOT_CONFIRMED/);
 const wide=inventory('192.168.1.4');wide.test[0].netmask='255.0.0.0';
 assert.throws(()=>network('192.168.1.4',wide),/LAN_SUBNET_NOT_APPROVED/);
});
test('pilot certificate checks issuer, private key, exact IP, EKU and expiry',t=>{
 const {pfx,passphrase,...f}=fixture(t,'192.168.1.4');
 assert.match(verifyPilotCertificate({...f,privateKey:undefined,pfx,passphrase}).issuerFingerprint,/^[A-F0-9:]+$/);
 assert.throws(()=>verifyPilotCertificate({...f,privateKey:undefined,pfx,passphrase:'wrong'}),/LAN_CERTIFICATE_NOT_APPROVED/);
 assert.match(verifyPilotCertificate(f).issuerFingerprint,/^[A-F0-9:]+$/);
 assert.throws(()=>verifyPilotCertificate({...f,address:'192.168.1.5'}),/LAN_CERTIFICATE_NOT_APPROVED/);
 assert.throws(()=>verifyPilotCertificate({...f,root:f.certificate}),/LAN_CERTIFICATE_NOT_APPROVED/);
 assert.throws(()=>verifyPilotCertificate({...f,now:Date.now()+7*86400000}),/LAN_CERTIFICATE_NOT_APPROVED/);
 assert.throws(()=>createLanPreview({...f,interfaces:inventory(f.address),isAuthorized:()=>false}),/LAN_AUTHORITY_REQUIRED/);
});
let selected;
try{selected=Object.values(os.networkInterfaces()).flat().find(x=>{
 try{return x.family==='IPv4'&&!x.internal&&network(x.address);}catch{return false;}
});}catch{/* sandbox may block interface enumeration */}
test('real trusted TLS on private interface, foreign origin and API denied, authority stop enforced', {skip:!selected&&!process.env.CI}, async t=>{
 assert.ok(selected,'CI requires a private IPv4 interface');
 const {privateKey,...f}=fixture(t,selected.address);let authorized=true;
 const lan=createLanPreview({...f,port:0,isAuthorized:()=>authorized});
 try{
  const {url}=await lan.listen();
  const request=(pathname,options={})=>new Promise((resolve,reject)=>{
   https.get(new URL(pathname,url),{ca:f.root,...options},r=>{let body='';r.on('data',c=>body+=c);r.on('end',()=>resolve({status:r.statusCode,body}));}).on('error',reject);
  });
  assert.equal((await request('/')).status,200);
  assert.equal((await request('/assets/main.js',{headers:{origin:new URL(url).origin}})).status,200);
  assert.equal((await request('/api/v1/receipts')).status,404);
  assert.equal((await request('/assets/main.js',{headers:{origin:'https://foreign.example'}})).status,403);
  await assert.rejects(request('/',{ca:undefined}),/certificate|issuer/i);
  authorized=false;
  assert.equal((await request('/')).status,403);
 }finally{await lan.close();}
});

test('encrypted TLS material is bound to branch, hub and IP; corruption never silently rotates',async t=>{
 const {createWindowsLanStore}=require('./windows-lan.cjs');
 const address='192.168.1.4',f=fixture(t,address),userData=fs.mkdtempSync(path.join(os.tmpdir(),'lan-store-'));
 t.after(()=>fs.rmSync(userData,{recursive:true,force:true}));
 const a={organizationId:'lab',branchId:'fresh-branch',hubId:'fresh-hub'};
 const key=require('node:crypto').randomBytes(32),crypto=require('node:crypto');
 const protector={encrypt(text){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([cipher.update(text),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]);},
  decrypt(bytes){const cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));cipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString();}};
 let issueCalls=0;
 const issue=async()=>{issueCalls++;return {root:new crypto.X509Certificate(f.root).raw.toString('base64'),certificate:new crypto.X509Certificate(f.certificate).raw.toString('base64'),pfx:f.pfx.toString('base64'),passphrase:f.passphrase};};
 const opts={userData,protector,issue,interfaces:inventory(address)};
 const store=createWindowsLanStore(opts);
 const first=await store.get(a,address);
 const reopened=await createWindowsLanStore(opts).get(a,address);
 assert.deepEqual(first,reopened);assert.equal(issueCalls,1);
 const dir=path.join(userData,'lan-authority'),files=fs.readdirSync(dir);
 assert.equal(files.length,1);const original=path.join(dir,files[0]);
 assert.equal(fs.readFileSync(original).includes(Buffer.from(f.passphrase)),false);
 await store.get({...a,branchId:'other-branch'},address);assert.equal(issueCalls,2);
 const other=fs.readdirSync(dir).find(x=>x!==files[0]);
 fs.copyFileSync(path.join(dir,other),original);
 await assert.rejects(store.get(a,address),/LAN_CERTIFICATE_REVIEW_REQUIRED/);assert.equal(issueCalls,2);
});
