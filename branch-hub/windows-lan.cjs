'use strict';
// Per-device/per-branch/per-IP short-lived pilot TLS. No system trust changes,
// private CA export, internet access or firewall changes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {issuePilotTls}=require('./pilot-tls-certificate.cjs');
const {network,verifyPilotCertificate}=require('./lan-preview.cjs');
const {boundedRead}=require('./windows-identity.cjs');
async function issueWindows(address,{loopbackLab=false}={}){
 if(process.platform!=='win32')throw Error('LAN_WINDOWS_REQUIRED');
 if(loopbackLab!==true||address!=='127.0.0.1')network(address);
 return issuePilotTls(address);
}
function unpack(value,address){
 const decode=field=>{
  if(typeof value[field]!=='string'||value[field].length>32768||!/^[A-Za-z0-9+/]+={0,2}$/.test(value[field]))throw Error('LAN_CERTIFICATE_NOT_APPROVED');
  return Buffer.from(value[field],'base64');
 };
 const root=new crypto.X509Certificate(decode('root')).toString(),certificate=new crypto.X509Certificate(decode('certificate')).toString();
 let material;
 if(typeof value.privateKey==='string'&&value.privateKey.length<16384&&value.pfx===undefined)material={root,certificate,privateKey:value.privateKey};
 else{
  if(typeof value.passphrase!=='string'||!/^[a-f0-9]{64}$/.test(value.passphrase)||value.privateKey!==undefined)throw Error('LAN_CERTIFICATE_NOT_APPROVED');
  material={root,certificate,pfx:decode('pfx'),passphrase:value.passphrase};
 }
 verifyPilotCertificate({address,...material});
 return material;
}
function createWindowsLanStore({userData,protector,issue=issueWindows,interfaces}){
 if(!path.isAbsolute(userData)||!protector)throw Error('INVALID_LAN_STORE_CONFIG');
 return Object.freeze({async get(identity,address){
  network(address,interfaces);
  const scope=[identity.organizationId,identity.branchId,identity.hubId,address];
  if(scope.some(s=>typeof s!=='string'||!s))throw Error('LAN_AUTHORITY_REQUIRED');
  const binding=JSON.stringify(scope),dir=path.join(userData,'lan-authority');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('INVALID_AUTHORITY_DIRECTORY');
  const file=path.join(dir,crypto.createHash('sha256').update(binding).digest('hex')+'.dpapi');
  let bytes;
  try{bytes=boundedRead(file,128*1024);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(bytes){
   try{
    const saved=JSON.parse(protector.decrypt(bytes));
    if(saved.binding!==binding)throw Error('LAN_CERTIFICATE_NOT_APPROVED');
    return unpack(saved,address);
   }catch{throw Error('LAN_CERTIFICATE_REVIEW_REQUIRED');}
  }
  const value={...await issue(address),binding},material=unpack(value,address);
  const tmp=path.join(dir,'.lan-'+crypto.randomUUID()+'.tmp');
  const fd=fs.openSync(tmp,'wx',0o600);
  try{try{fs.writeFileSync(fd,protector.encrypt(JSON.stringify(value)));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   fs.linkSync(tmp,file);
  }finally{fs.rmSync(tmp,{force:true});}
  return material;
 }});
}
module.exports={createWindowsLanStore,issueWindows};
