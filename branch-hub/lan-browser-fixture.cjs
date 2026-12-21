'use strict';
// CI-only trust fixture on an ephemeral Ubuntu hosted runner. Never package
// these keys or run trust-store installation on a real branch machine.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {network}=require('./lan-preview.cjs');
function prepare(dir){
 const address=Object.values(os.networkInterfaces()).flat().filter(Boolean).map(x=>x.address).find(x=>{try{return network(x);}catch{return false;}});
 if(!address)throw Error('LAN_CI_INTERFACE_REQUIRED');
 const openssl=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
 openssl('req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','2','-subj','/CN=Premier CI only LAN root',
  '-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout','ca.key','-out','ca.pem');
 openssl('req','-newkey','rsa:2048','-nodes','-subj','/CN='+address,'-keyout','leaf.key','-out','leaf.csr');
 fs.writeFileSync(path.join(dir,'leaf.ext'),'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:'+address+'\n');
 openssl('x509','-req','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-days','1','-sha256','-extfile','leaf.ext','-out','leaf.pem');
 fs.rmSync(path.join(dir,'ca.key'));
 fs.writeFileSync(path.join(dir,'address'),address);
}
if(require.main===module){if(process.env.CI!=='true'||process.platform!=='linux')throw Error('CI_ONLY');prepare(process.argv[2]);}
module.exports={prepare};
