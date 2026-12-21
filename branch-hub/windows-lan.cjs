'use strict';
// Per-device/per-branch/per-IP short-lived pilot TLS. No system trust changes,
// private CA export, internet access or firewall changes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const {network,verifyPilotCertificate}=require('./lan-preview.cjs');
const {boundedRead}=require('./windows-identity.cjs');
const issueScript=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$ip=$env:PREMIER_LAN_IP
$ca=$null
$leaf=$null
$stage="ROOT"
try {
 try {
 $ca=New-SelfSignedCertificate -Type Custom -Subject ('CN=PremierOS Test LAN '+$env:PREMIER_LAN_ID) -CertStoreLocation 'Cert:\CurrentUser\My' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyUsage CertSign,CRLSign -KeyExportPolicy NonExportable -Provider 'Microsoft Software Key Storage Provider' -TextExtension @('2.5.29.19={critical}{text}ca=1&pathlength=0') -NotBefore (Get-Date).AddMinutes(-5) -NotAfter (Get-Date).AddDays(7)
 $stage="LEAF"
 $leaf=New-SelfSignedCertificate -Type Custom -Subject ('CN='+$ip) -CertStoreLocation 'Cert:\CurrentUser\My' -Signer $ca -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyUsage DigitalSignature,KeyEncipherment -KeyExportPolicy Exportable -Provider 'Microsoft Software Key Storage Provider' -TextExtension @('2.5.29.19={critical}{text}ca=0',('2.5.29.17={text}IPAddress='+$ip),'2.5.29.37={text}1.3.6.1.5.5.7.3.1') -NotBefore (Get-Date).AddMinutes(-5) -NotAfter (Get-Date).AddDays(6)
 $stage="EXPORT"
 $result=@{root=[Convert]::ToBase64String($ca.RawData);certificate=[Convert]::ToBase64String($leaf.RawData);pfx=[Convert]::ToBase64String($leaf.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,$env:PREMIER_LAN_PASSPHRASE))}
} finally {
 try {if($leaf){Remove-Item -LiteralPath ('Cert:\CurrentUser\My\'+$leaf.Thumbprint) -DeleteKey -Force -ErrorAction Stop}}
 catch {$stage='LEAF_CLEANUP';throw}
 finally {if($ca){Remove-Item -LiteralPath ('Cert:\CurrentUser\My\'+$ca.Thumbprint) -DeleteKey -Force -ErrorAction Stop}}
}
 } catch {
  $safeId=$_.FullyQualifiedErrorId -replace '[^A-Za-z0-9_.-]','_'
  [Console]::Error.WriteLine('LAB_CERT_STAGE_'+$stage+'__'+$safeId.Substring(0,[Math]::Min($safeId.Length,90)))
  exit 1
 }
$result | ConvertTo-Json -Compress
`;
async function issueWindows(address,{loopbackLab=false}={}){
 if(process.platform!=='win32')throw Error('LAN_WINDOWS_REQUIRED');
 if(loopbackLab!==true||address!=='127.0.0.1')network(address);
 const passphrase=crypto.randomBytes(32).toString('hex');
 const systemRoot=process.env.SystemRoot;
 if(!systemRoot||!path.isAbsolute(systemRoot))throw Error('LAN_CERTIFICATE_ISSUE_FAILED');
 try{
  const {stdout}=await promisify(execFile)(path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
   ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(issueScript,'utf16le').toString('base64')],
   {windowsHide:true,timeout:90000,maxBuffer:65536,env:{...process.env,PREMIER_LAN_IP:address,PREMIER_LAN_ID:crypto.randomUUID(),PREMIER_LAN_PASSPHRASE:passphrase}});
  return {...JSON.parse(stdout),passphrase};
 }catch(e){/* Only a fixed stage and sanitized PS error identifier, never raw output/material. */
  const marker=String(e?.stderr||'').match(/LAB_CERT_STAGE_[A-Z_]+__[A-Za-z0-9_.-]{1,90}/)?.[0];
  if(marker&&process.env.CI==='true')console.error(marker);
  throw Error('LAN_CERTIFICATE_ISSUE_FAILED');
 }
}
function unpack(value,address){
 if(typeof value.passphrase!=='string'||!/^[a-f0-9]{64}$/.test(value.passphrase))throw Error('LAN_CERTIFICATE_NOT_APPROVED');
 const decode=field=>{
  if(typeof value[field]!=='string'||value[field].length>32768||!/^[A-Za-z0-9+/]+={0,2}$/.test(value[field]))throw Error('LAN_CERTIFICATE_NOT_APPROVED');
  return Buffer.from(value[field],'base64');
 };
 const root=new crypto.X509Certificate(decode('root')).toString(),certificate=new crypto.X509Certificate(decode('certificate')).toString();
 const material={root,certificate,pfx:decode('pfx'),passphrase:value.passphrase};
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
