'use strict';
// Minimal RFC 5280 encoding for this one private-IP pilot profile only.
// Cryptographic key generation, signing and verification use Node/OpenSSL;
// no custom crypto, trust-store writes, certificate parser or external PKI.
const crypto=require('node:crypto'),net=require('node:net');
const seq=(...items)=>der(0x30,Buffer.concat(items));
const set=(...items)=>der(0x31,Buffer.concat(items));
function der(tag,bytes){
 const body=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
 const size=body.length;
 let len;
 if(size<128)len=Buffer.from([size]);
 else{const octets=[];for(let n=size;n;n=Math.floor(n/256))octets.unshift(n&255);len=Buffer.from([0x80|octets.length,...octets]);}
 return Buffer.concat([Buffer.from([tag]),len,body]);
}
function oid(name){
 const parts=name.split('.').map(Number),octets=[];
 for(const v of [parts[0]*40+parts[1],...parts.slice(2)]){
  const a=[v&127];for(let n=Math.floor(v/128);n;n=Math.floor(n/128))a.unshift((n&127)|128);
  octets.push(...a);
 }
 return der(0x06,octets);
}
function integer(bytes){
 const b=Buffer.from(bytes);
 if((b[0]&128)!==0)return der(0x02,Buffer.concat([Buffer.from([0]),b]));
 return der(0x02,b);
}
const bool=()=>der(0x01,[0xff]);
const bit=(bytes,unused=0)=>der(0x03,Buffer.concat([Buffer.from([unused]),Buffer.from(bytes)]));
const extension=(id,value,critical=false)=>seq(oid(id),...(critical?[bool()]:[]),der(0x04,value));
const name=cn=>seq(set(seq(oid('2.5.4.3'),der(0x0c,Buffer.from(cn,'utf8')))));
const algorithm=()=>seq(oid('1.2.840.113549.1.1.11'),der(0x05,[]));
function time(ms){
 const date=new Date(ms),year=date.getUTCFullYear();
 if(year<1950||year>=2050)throw Error('LAN_CERTIFICATE_CLOCK_REVIEW');
 return der(0x17,Buffer.from(date.toISOString().slice(2,19).replace(/[-:T]/g,'')+'Z'));
}
const serial=()=>{const bytes=crypto.randomBytes(16);bytes[0]=(bytes[0]&0x7f)|1;return integer(bytes);};
function makeCertificate({subject,issuer,publicKey,signer,from,to,extensions}){
 const tbs=seq(der(0xa0,integer([2])),serial(),algorithm(),issuer,seq(time(from),time(to)),subject,
  publicKey.export({format:'der',type:'spki'}),der(0xa3,seq(...extensions)));
 return seq(tbs,algorithm(),bit(crypto.sign('RSA-SHA256',tbs,signer)));
}
function issuePilotTls(address,{now=Date.now()}={}){
 if(!net.isIPv4(address)||!Number.isSafeInteger(now))throw Error('LAN_PRIVATE_ADDRESS_REQUIRED');
 const ca=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
 const leaf=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
 const rootName=name('PremierOS Pilot '+crypto.randomUUID()),leafName=name(address);
 // RFC 5280 key identifiers: SHA-1 over the RSA subjectPublicKey bits,
 // solely an identifier, never a signature/hash of authenticated traffic.
 const keyId=k=>crypto.createHash('sha1').update(k.export({format:'der',type:'pkcs1'})).digest();
 const rootId=keyId(ca.publicKey),leafId=keyId(leaf.publicKey);
 const root=makeCertificate({subject:rootName,issuer:rootName,publicKey:ca.publicKey,signer:ca.privateKey,from:now-5*60000,to:now+7*86400000,
  extensions:[extension('2.5.29.19',seq(bool(),integer([0])),true),extension('2.5.29.15',bit([0x06],1),true),extension('2.5.29.14',der(0x04,rootId))]});
 const certificate=makeCertificate({subject:leafName,issuer:rootName,publicKey:leaf.publicKey,signer:ca.privateKey,from:now-5*60000,to:now+6*86400000,
  extensions:[extension('2.5.29.19',seq(),true),extension('2.5.29.15',bit([0xa0],5),true),
   extension('2.5.29.14',der(0x04,leafId)),extension('2.5.29.35',seq(der(0x80,rootId))),
   extension('2.5.29.37',seq(oid('1.3.6.1.5.5.7.3.1'))),extension('2.5.29.17',seq(der(0x87,address.split('.').map(Number))))]});
 const r=new crypto.X509Certificate(root),l=new crypto.X509Certificate(certificate);
 if(!r.ca||l.ca||!r.verify(r.publicKey)||!l.verify(r.publicKey)||!l.checkIssued(r)||!l.checkPrivateKey(leaf.privateKey)||l.checkIP(address)!==address||
  !l.keyUsage?.includes('1.3.6.1.5.5.7.3.1'))throw Error('LAN_CERTIFICATE_NOT_APPROVED');
 // CA private KeyObject stays in this function, never exported or persisted.
 return {root:root.toString('base64'),certificate:certificate.toString('base64'),privateKey:leaf.privateKey.export({format:'pem',type:'pkcs8'}).toString()};
}
module.exports={issuePilotTls};
