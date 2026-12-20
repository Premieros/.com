'use strict';
const crypto=require('node:crypto');
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{3,80}$/.test(v);
const exact=(o,fields)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===fields.length&&fields.every(f=>Object.hasOwn(o,f));
const FIELDS=['operation','origin','organizationId','branchId','hubId','epoch','publicKey','issuedAt','nonce'];
const WINDOW=120000;
function httpsOrigin(v){
 try{const u=new URL(v);return typeof v==='string'&&v.length<=255&&u.protocol==='https:'&&u.origin===v&&u.hostname.length>0;}catch{return false;}
}
function canonicalBytes(p){
 return Buffer.from(JSON.stringify(['premier-hub-maintenance-v1',...FIELDS.map(f=>p[f])]));
}
function signMaintenance({operation,origin,organizationId,branchId,hubId,epoch,privateKey,issuedAt}){
 const publicKey=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'}).toString('base64url');
 const p={operation,origin,organizationId,branchId,hubId,epoch,publicKey,issuedAt,nonce:crypto.randomBytes(24).toString('base64url')};
 return {...p,proof:crypto.sign(null,canonicalBytes(p),privateKey).toString('base64url')};
}
function verifyMaintenance(p,t){
 const fail=()=>{throw Error('INVALID_HUB_MAINTENANCE_PROOF');};
 if(!exact(p,[...FIELDS,'proof'])||!['refresh','renew'].includes(p.operation)||!httpsOrigin(p.origin)||
 !validId(p.organizationId)||!validId(p.branchId)||!validId(p.hubId)||!Number.isSafeInteger(p.epoch)||p.epoch<1||
 !Number.isSafeInteger(p.issuedAt)||p.issuedAt<0||Math.abs(t-p.issuedAt)>WINDOW||
 typeof p.nonce!=='string'||!/^[A-Za-z0-9_-]{32}$/.test(p.nonce)||
 typeof p.publicKey!=='string'||! /^[A-Za-z0-9_-]{59}$/.test(p.publicKey)||
 typeof p.proof!=='string'||! /^[A-Za-z0-9_-]{86}$/.test(p.proof))fail();
 try{
  const raw=Buffer.from(p.publicKey,'base64url'),sig=Buffer.from(p.proof,'base64url');
  const key=crypto.createPublicKey({key:raw,type:'spki',format:'der'});
  if(key.asymmetricKeyType!=='ed25519'||raw.toString('base64url')!==p.publicKey||
    !key.export({type:'spki',format:'der'}).equals(raw)||sig.length!==64||sig.toString('base64url')!==p.proof||
    !crypto.verify(null,canonicalBytes(p),key,sig))fail();
  return crypto.createHash('sha256').update(raw).digest('hex');
 }catch{fail();}
}
module.exports={signMaintenance,verifyMaintenance,httpsOrigin};
