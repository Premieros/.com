'use strict';
// TEST ONLY. This operator console is a separate process and separate artifact;
// it has no connection with production, never imports real branch data, and
// only exposes the two signed device protocol routes on 127.0.0.1.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),https=require('node:https');
const {execFile,spawn}=require('node:child_process'),{promisify}=require('node:util'),readline=require('node:readline/promises');
const {createPilotIssuer}=require('./control-plane/issuer.cjs'),{createPilotApi}=require('./control-plane/pilot-api.cjs');
const {issueWindows}=require('./windows-lan.cjs'),{boundedRead}=require('./windows-identity.cjs');
const {ORIGIN,createLabLoopbackFetch}=require('./lab-loopback-fetch.cjs');
const MANAGER='local.lab.manager',HOST='127.0.0.1',PORT=3947;
const protectionScript=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String($env:PREMIER_LAB_BYTES)
$entropy=[Text.Encoding]::UTF8.GetBytes('PremierOS Local Lab Issuer v1')
$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser
if($env:PREMIER_LAB_MODE -eq 'protect'){$output=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,$scope)}
elseif($env:PREMIER_LAB_MODE -eq 'unprotect'){$output=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,$scope)}
else{throw 'Invalid mode'}
[Convert]::ToBase64String($output)
`;
async function dpapi(mode,input){
 try{
  const {stdout}=await promisify(execFile)(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(protectionScript,'utf16le').toString('base64')],
  {windowsHide:true,timeout:30000,maxBuffer:128*1024,env:{...process.env,PREMIER_LAB_MODE:mode,PREMIER_LAB_BYTES:input.toString('base64')}});
  return Buffer.from(stdout.trim(),'base64');
 }catch{throw Error('LAB_DPAPI_FAILED');}
}
function exclusive(file,bytes){
 const tmp=file+'.'+crypto.randomUUID()+'.tmp',fd=fs.openSync(tmp,'wx',0o600);
 try{try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.linkSync(tmp,file);}finally{fs.rmSync(tmp,{force:true});}
}
function existing(file){try{return fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function loadOrCreate(dir,{protect=dpapi,issue=()=>issueWindows(HOST,{loopbackLab:true})}={}){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});if(!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink())throw Error('INVALID_LAB_DIRECTORY');
 const file=path.join(dir,'issuer.dpapi'),registryPath=path.join(dir,'registry.sqlite');
 let value;
 if(existing(file))value=JSON.parse((await protect('unprotect',boundedRead(file,128*1024))).toString());
 else{
  if(existing(registryPath)||existing(path.join(dir,'public-ca.pem')))throw Error('LAB_RECOVERY_REQUIRED');
  const key=crypto.generateKeyPairSync('ed25519').privateKey;
  value={branchId:'pilot-513-local-'+crypto.randomBytes(8).toString('hex'),key:key.export({type:'pkcs8',format:'pem'}),tls:await issue()};
  exclusive(file,await protect('protect',Buffer.from(JSON.stringify(value))));
 }
 if(!/^pilot-513-local-[a-f0-9]{16}$/.test(value.branchId))throw Error('LAB_RECOVERY_REQUIRED');
 const key=crypto.createPrivateKey(value.key),pin=crypto.createHash('sha256').update(crypto.createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');
 if(key.asymmetricKeyType!=='ed25519')throw Error('LAB_RECOVERY_REQUIRED');
 const root=new crypto.X509Certificate(Buffer.from(value.tls.root,'base64')),leaf=new crypto.X509Certificate(Buffer.from(value.tls.certificate,'base64'));
 if(!root.ca||!root.verify(root.publicKey)||leaf.ca||!leaf.verify(root.publicKey)||!leaf.checkIssued(root)||leaf.checkIP(HOST)!==HOST||
    !leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.1')||Date.now()<Date.parse(leaf.validFrom)||Date.now()>=Date.parse(leaf.validTo))throw Error('LAB_CERTIFICATE_REVIEW_REQUIRED');
 if(value.tls.privateKey&&!leaf.checkPrivateKey(crypto.createPrivateKey(value.tls.privateKey)))throw Error('LAB_CERTIFICATE_REVIEW_REQUIRED');
 const publicFile=path.join(dir,'public-ca.pem');
 if(existing(publicFile)){
  if(new crypto.X509Certificate(boundedRead(publicFile,16384)).fingerprint256!==root.fingerprint256)throw Error('LAB_CA_NOT_APPROVED');
 }else exclusive(publicFile,Buffer.from(root.toString()));
 for(const name of ['registry.sqlite','registry.sqlite-wal','registry.sqlite-shm']){const info=existing(path.join(dir,name));if(info&&(!info.isFile()||info.isSymbolicLink()))throw Error('INVALID_LAB_REGISTRY');}
 return {scope:{organizationId:'pilot-513-local-only',branchId:value.branchId,userId:'local-lab-manager'},registryPath,key,pin,root:root.toString(),caPin:root.fingerprint256,
  tls:value.tls.privateKey?{key:value.tls.privateKey,cert:leaf.toString()}:{pfx:Buffer.from(value.tls.pfx,'base64'),passphrase:value.tls.passphrase},leafPin:leaf.fingerprint256};
}
async function startLab(config){
 let issuer,api;const sockets=new Set();
 const server=https.createServer({...config.tls,minVersion:'TLSv1.2'},async(req,res)=>{
  const deny=status=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end('{"error":"LAB_ROUTE_DENIED"}');};
  try{
   if(!api||req.socket.remoteAddress!==HOST||req.headers.host!==HOST+':'+PORT||req.method!=='POST'||
      !['/api/local-hub/v1/hub/link','/api/local-hub/v1/hub/maintenance'].includes(req.url)||req.headers.authorization)return deny(403);
   let size=0;const chunks=[];
   for await(const c of req){size+=c.length;if(size>4096)return deny(413);chunks.push(c);}
   const answer=await api(new Request(ORIGIN+req.url,{method:'POST',headers:{origin:req.headers.origin||'','content-type':req.headers['content-type']||''},body:Buffer.concat(chunks)}));
   res.writeHead(answer.status,Object.fromEntries(answer.headers));res.end(Buffer.from(await answer.arrayBuffer()));
  }catch{if(!res.headersSent)deny(503);else res.destroy();}
 });
 server.maxConnections=8;server.requestTimeout=10000;server.headersTimeout=5000;
 server.on('connection',s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));});
 const close=async()=>{for(const s of sockets)s.destroy();if(server.listening)await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));issuer?.close();};
 try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(PORT,HOST,resolve);});
  // Only after taking the exclusive listener port may a process open registry.
  issuer=createPilotIssuer({registryPath:config.registryPath,signingKey:config.key,
   authorizeOnline:async(session,branchId)=>session===MANAGER&&branchId===config.scope.branchId?{...config.scope,pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}:null,
   authorizeRegisteredHub:binding=>binding.organizationId===config.scope.organizationId&&binding.branchId===config.scope.branchId&&binding.userId===config.scope.userId});
  api=createPilotApi({origin:ORIGIN,issuer,enabled:true,linkEnabled:true,maintenanceEnabled:true});
  const fetch=createLabLoopbackFetch(config.root,config.caPin);
  const check=await fetch(ORIGIN+'/api/local-hub/v1/hub/link',{method:'POST',headers:{origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify({origin:ORIGIN})});
  if(check.status!==400)throw Error('LAB_TLS_NOT_CONFIRMED');
  return {issuer,close};
 }catch(e){await close();throw e;}
}
async function main(){
 if(process.platform!=='win32'||!process.env.LOCALAPPDATA||!path.isAbsolute(process.env.LOCALAPPDATA))throw Error('WINDOWS_LOCAL_LAB_REQUIRED');
 const dir=path.join(process.env.LOCALAPPDATA,'PremierOS-Local-Lab-Issuer'),config=await loadOrCreate(dir);
 const lab=await startLab(config),ui=readline.createInterface({input:process.stdin,output:process.stdout});
 const executable=path.join(__dirname,'PremierOS-Branch-Hub-Local-Lab.exe');
 try{
  if(!fs.existsSync(executable))throw Error('LAB_EXE_MISSING');
  console.log('\nTEST ONLY — isolated local branch: '+config.scope.branchId+'\nNo Internet, no production, no sales. Keep this console open.\nIssuer pin: '+config.pin);
  const launch=()=>{const child=spawn(executable,['--premier-renewal-origin='+ORIGIN,'--premier-issuer-pin='+config.pin,'--premier-lab-ca-pin='+config.caPin],{stdio:'ignore',detached:true,windowsHide:false});child.on('error',()=>console.log('Hub launch failed.'));child.unref();};
  launch();
  for(;;){
   const command=(await ui.question('\n[L]ink approval  [S]tatus  [R]eopen hub  [X]Permanent stop  [Q]uit: ')).trim().toUpperCase();
   const issuer=lab.issuer,branchId=config.scope.branchId;
   try{
    if(command==='Q')break;
    if(command==='R'){launch();continue;}
    if(command==='S'){const state=await issuer.status(MANAGER,branchId);console.log(JSON.stringify(state,null,2));continue;}
    if(command==='L'){
     const code=(await ui.question('Paste one-use code from Hub: ')).trim();
     const result=await issuer.inspectLink(MANAGER,{branchId,code,origin:ORIGIN});
     console.log('Compare the device SHA-256 fingerprint shown in Hub: '+result.fingerprint);
     if((await ui.question('Type APPROVE only if the fingerprint matches: ')).trim()==='APPROVE'){
      await issuer.approveLink(MANAGER,{branchId,code,origin:ORIGIN,fingerprint:result.fingerprint});console.log('Approved locally. Wait for Hub confirmation.');
     }continue;
    }
    if(command==='X'){
     const state=await issuer.status(MANAGER,branchId);
     if(!state.registered||state.suspended){console.log('Not registered or already stopped.');continue;}
     if((await ui.question('Permanent test-only stop; type STOP to confirm: ')).trim()==='STOP'){
      await issuer.revoke(MANAGER,{branchId,kind:'hub',targetId:state.hubId});console.log('Pending receipt. Check S after Hub maintenance or restart.');
     }
    }
   }catch(e){console.log('Operation not confirmed: '+(/^[A-Z0-9_]+$/.test(e?.message)?e.message:'LAB_OPERATION_FAILED'));}
  }
 }finally{ui.close();await lab.close();}
}
if(require.main===module)main().catch(e=>{console.error('Local lab stopped: '+(/^[A-Z0-9_]+$/.test(e?.message)?e.message:'LAB_START_FAILED'));process.exitCode=1;});
module.exports={loadOrCreate,startLab,MANAGER,dpapi};
