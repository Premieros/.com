'use strict';
const crypto=require('node:crypto');
const {httpsOrigin}=require('./maintenance-proof.cjs');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const codeValid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{32}$/.test(v);
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const fields=['operation','origin','code','publicKey','issuedAt','nonce'];
const bytes=p=>Buffer.from(JSON.stringify(['premier-hub-first-link-v1',...fields.map(k=>p[k])]));
function signLink({operation,origin,code,privateKey,issuedAt}){
 const publicKey=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'}).toString('base64url');
 const p={operation,origin,code,publicKey,issuedAt,nonce:crypto.randomBytes(24).toString('base64url')};
 return {...p,proof:crypto.sign(null,bytes(p),privateKey).toString('base64url')};
}
function verifyLink(p,now){
 const fail=()=>{throw Error('INVALID_HUB_LINK_PROOF');};
 if(!exact(p,[...fields,'proof'])||!['begin','poll'].includes(p.operation)||!httpsOrigin(p.origin)||
 !codeValid(p.code)||!codeValid(p.nonce)||!Number.isSafeInteger(p.issuedAt)||p.issuedAt<0||Math.abs(now-p.issuedAt)>120000||
 typeof p.publicKey!=='string'||! /^[A-Za-z0-9_-]{59}$/.test(p.publicKey)||
 typeof p.proof!=='string'||! /^[A-Za-z0-9_-]{86}$/.test(p.proof))fail();
 try{
  const raw=Buffer.from(p.publicKey,'base64url'),sig=Buffer.from(p.proof,'base64url');
  const key=crypto.createPublicKey({key:raw,type:'spki',format:'der'});
  if(key.asymmetricKeyType!=='ed25519'||raw.toString('base64url')!==p.publicKey||!key.export({type:'spki',format:'der'}).equals(raw)||
   sig.length!==64||sig.toString('base64url')!==p.proof||!crypto.verify(null,bytes(p),key,sig))fail();
  return {id:hash(p.code),fingerprint:hash(raw)};
 }catch{fail();}
}
module.exports={signLink,verifyLink,codeValid,hash};
