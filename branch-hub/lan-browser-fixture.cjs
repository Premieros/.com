'use strict';
// CI-only trust fixture on an ephemeral Ubuntu hosted runner. Never package
// these keys or run trust-store installation on a real branch machine.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {network}=require('./lan-preview.cjs');
function prepare(dir){
 const address=Object.values(os.networkInterfaces()).flat().filter(Boolean).map(x=>x.address).find(x=>{try{return network(x);}catch{return false;}});
 if(!address)throw Error('LAN_CI_INTERFACE_REQUIRED');
 const {issuePilotTls}=require('./pilot-tls-certificate.cjs');
 const {X509Certificate}=require('node:crypto');
 const tls=issuePilotTls(address);
 fs.writeFileSync(path.join(dir,'ca.pem'),new X509Certificate(Buffer.from(tls.root,'base64')).toString(),{mode:0o600});
 fs.writeFileSync(path.join(dir,'leaf.pem'),new X509Certificate(Buffer.from(tls.certificate,'base64')).toString(),{mode:0o600});
 fs.writeFileSync(path.join(dir,'leaf.key'),tls.privateKey,{mode:0o600});
 fs.writeFileSync(path.join(dir,'address'),address);
}
if(require.main===module){if(process.env.CI!=='true'||process.platform!=='linux')throw Error('CI_ONLY');prepare(process.argv[2]);}
module.exports={prepare};
