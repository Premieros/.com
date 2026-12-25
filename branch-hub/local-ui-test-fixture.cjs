'use strict';
const crypto=require('node:crypto');
const os=require('node:os');
const fs=require('node:fs');
const path=require('node:path');

// Synthetic authority solely for isolated tests, never distributed in installer.
function fixture(root){
 const central=crypto.generateKeyPairSync('ed25519');
 const hub=crypto.generateKeyPairSync('ed25519');
 const now=Date.now(),binding={organizationId:'org_ui_lab',branchId:'branch_ui_lab',hubId:'hub_ui_lab',epoch:1};
 const fingerprint=crypto.createHash('sha256').update(hub.publicKey.export({format:'der',type:'spki'})).digest('hex');
 const sign=claim=>{const b=Buffer.from(JSON.stringify(claim));return b.toString('base64url')+'.'+crypto.sign(null,b,central.privateKey).toString('base64url');};
 const issuedAt=now-1000,expiresAt=now+60*60*1000;
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'premier-ui-lab-'));
 let suspended=false;
 return {config:{ignoreEnvironment:true,host:'127.0.0.1',port:0,organizationId:binding.organizationId,
  branchId:binding.branchId,dataDir,localUiDir:root,security:{trustedPublicKey:central.publicKey,hubPrivateKey:hub.privateKey,
   enrollment:sign({format:1,type:'hub-enrollment',...binding,hubKeyFingerprint:fingerprint,issuedAt,expiresAt}),
   revocations:sign({format:1,type:'hub-revocations',...binding,sequence:1,issuedAt,expiresAt,
    grantIds:[],deviceIds:[],userIds:[]}),isSuspended:()=>suspended}},
  suspend(){suspended=true;},cleanup(){fs.rmSync(dataDir,{recursive:true,force:true});}};
}
module.exports={fixture};
