'use strict';
// Per-device/per-branch/per-IP short-lived pilot TLS. No system trust changes,
// private CA export, internet access or firewall changes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const {network,verifyPilotCertificate}=require('./lan-preview.cjs');
const {boundedRead}=require('./windows-identity.cjs');
// CertificateRequest uses the Windows .NET cryptographic APIs and generates
// ephemeral RSA keys; it does not need the PowerShell Cert: drive/provider.
const issueScript=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$rootKey=$null
$leafKey=$null
$root=$null
$leafPublic=$null
$rng=$null
$stage='DOTNET'
try {
 Add-Type -AssemblyName System.Security
 $hash=[System.Security.Cryptography.HashAlgorithmName]::SHA256
 $padding=[System.Security.Cryptography.RSASignaturePadding]::Pkcs1
 $now=[DateTimeOffset]::UtcNow
 $start=$now.AddMinutes(-5)
 $stage='ROOT'
 $rootKey=[System.Security.Cryptography.RSA]::Create()
 $rootKey.KeySize=2048
 if($rootKey -is [System.Security.Cryptography.RSACryptoServiceProvider]){$rootKey.PersistKeyInCsp=$false}
 $rootName=[System.Security.Cryptography.X509Certificates.X500DistinguishedName]::new('CN=PremierOS Test LAN '+$env:PREMIER_LAN_ID)
 $rootReq=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new($rootName,$rootKey,$hash,$padding)
 $rootReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$true,0,$true))
 $usage=[System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::CrlSign
 $rootReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($usage,$true))
 $rootReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509SubjectKeyIdentifierExtension]::new($rootReq.PublicKey,$false))
 $root=$rootReq.CreateSelfSigned($start,$now.AddDays(7))
 $stage='LEAF'
 $leafKey=[System.Security.Cryptography.RSA]::Create()
 $leafKey.KeySize=2048
 if($leafKey -is [System.Security.Cryptography.RSACryptoServiceProvider]){$leafKey.PersistKeyInCsp=$false}
 $ip=$env:PREMIER_LAN_IP
 $leafName=[System.Security.Cryptography.X509Certificates.X500DistinguishedName]::new('CN='+$ip)
 $leafReq=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new($leafName,$leafKey,$hash,$padding)
 $leafReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
 $leafUsage=[System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment
 $leafReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($leafUsage,$true))
 $oids=[System.Security.Cryptography.OidCollection]::new()
 [void]$oids.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
 $leafReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($oids,$false))
 $san=[System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
 $san.AddIpAddress([System.Net.IPAddress]::Parse($ip))
 $leafReq.CertificateExtensions.Add($san.Build($false))
 $serial=[byte[]]::new(16)
 $rng=[System.Security.Cryptography.RandomNumberGenerator]::Create()
 $rng.GetBytes($serial)
 $serial[0]=($serial[0] -band 127) -bor 1
 $leafPublic=$leafReq.Create($root,$start,$now.AddDays(6),$serial)
 $stage='EXPORT'
 $params=$leafKey.ExportParameters($true)
 $jwk=@{n=[Convert]::ToBase64String($params.Modulus);e=[Convert]::ToBase64String($params.Exponent);d=[Convert]::ToBase64String($params.D);p=[Convert]::ToBase64String($params.P);q=[Convert]::ToBase64String($params.Q);dp=[Convert]::ToBase64String($params.DP);dq=[Convert]::ToBase64String($params.DQ);qi=[Convert]::ToBase64String($params.InverseQ)}
 $result=@{root=[Convert]::ToBase64String($root.RawData);certificate=[Convert]::ToBase64String($leafPublic.RawData);jwk=$jwk}
} catch {
 $safeId=$_.FullyQualifiedErrorId -replace '[^A-Za-z0-9_.-]','_'
 [Console]::Error.WriteLine('LAB_CERT_STAGE_'+$stage+'__'+$safeId.Substring(0,[Math]::Min($safeId.Length,90)))
 exit 1
} finally {
 foreach($item in @($leafPublic,$root,$rng,$leafKey,$rootKey)){if($null -ne $item){$item.Dispose()}}
}
$result | ConvertTo-Json -Compress
`;
async function issueWindows(address,{loopbackLab=false}={}){
 if(process.platform!=='win32')throw Error('LAN_WINDOWS_REQUIRED');
 if(loopbackLab!==true||address!=='127.0.0.1')network(address);
 const systemRoot=process.env.SystemRoot;
 if(!systemRoot||!path.isAbsolute(systemRoot))throw Error('LAN_CERTIFICATE_ISSUE_FAILED');
 try{
  const {stdout}=await promisify(execFile)(path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
   ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(issueScript,'utf16le').toString('base64')],
   {windowsHide:true,timeout:90000,maxBuffer:65536,env:{...process.env,PREMIER_LAN_IP:address,PREMIER_LAN_ID:crypto.randomUUID()}});
  const output=JSON.parse(stdout),key={kty:'RSA'};
  for(const field of ['n','e','d','p','q','dp','dq','qi'])key[field]=Buffer.from(output.jwk[field],'base64').toString('base64url');
  const privateKey=crypto.createPrivateKey({key,format:'jwk'}).export({format:'pem',type:'pkcs8'}).toString();
  return {root:output.root,certificate:output.certificate,privateKey};
 }catch(e){/* Only a fixed stage and sanitized PS error identifier, never raw output/material. */
  const marker=String(e?.stderr||'').match(/LAB_CERT_STAGE_[A-Z_]+__[A-Za-z0-9_.-]{1,90}/)?.[0];
  if(marker&&process.env.CI==='true')console.error(marker);
  throw Error('LAN_CERTIFICATE_ISSUE_FAILED');
 }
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
