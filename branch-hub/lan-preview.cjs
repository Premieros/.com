'use strict';
// Isolated HTTPS screen-delivery listener. No ERP API/database, proxy, pairing,
// or cloud fallback; a privileged enrolled desktop must supply authority.
// Do not expose this pilot to the Internet or create a broad firewall rule.
const https=require('node:https');
const net=require('node:net');
const tls=require('node:tls');
const os=require('node:os');
const crypto=require('node:crypto');
const {loadLocalUi}=require('./local-ui.cjs');
const HOUR=3600000;
const ipNumber=ip=>net.isIPv4(ip)?ip.split('.').reduce((v,n)=>((v<<8)|Number(n))>>>0,0):null;
function privateIp(ip){
 const n=ipNumber(ip);
 return n!==null&&((n>>>24)===10||(n>>>20)===0xac1||(n>>>16)===0xc0a8);
}
function network(address,interfaces=os.networkInterfaces()){
 if(!privateIp(address))throw Error('LAN_PRIVATE_ADDRESS_REQUIRED');
 const matches=Object.values(interfaces).flat().filter(x=>x&&x.family==='IPv4'&&!x.internal&&x.address===address);
 if(matches.length!==1)throw Error('LAN_INTERFACE_NOT_CONFIRMED');
 const n=ipNumber(matches[0].netmask);
 if(n===null)throw Error('LAN_INVALID_NETMASK');
 const bits=n.toString(2).padStart(32,'0');
 if(!/^1+0+$/.test(bits))throw Error('LAN_INVALID_NETMASK');
 const prefix=bits.indexOf('0');
 // Limit the pilot to a reasonably bounded local subnet; no public/wide bind.
 if(prefix<16||prefix>30)throw Error('LAN_SUBNET_NOT_APPROVED');
 const own=ipNumber(address),start=(own&n)>>>0,broadcast=(start|(~n>>>0))>>>0;
 if(own===start||own===broadcast)throw Error('LAN_INVALID_INTERFACE_ADDRESS');
 return Object.freeze({address,prefix,contains(remote){
  if(typeof remote==='string'&&remote.startsWith('::ffff:'))remote=remote.slice(7);
  const peer=ipNumber(remote);
  return privateIp(remote)&&peer>start&&peer<broadcast&&((peer&n)>>>0)===start;
 }});
}
function verifyPilotCertificate({address,root,certificate,privateKey,pfx,passphrase,now=Date.now()}){
 if(!privateIp(address))throw Error('LAN_PRIVATE_ADDRESS_REQUIRED');
 try{
  const ca=new crypto.X509Certificate(root),leaf=new crypto.X509Certificate(certificate);
  if((privateKey!=null)===(pfx!=null))throw Error("LAN_CERTIFICATE_NOT_APPROVED");
  const key=privateKey!=null?crypto.createPrivateKey(privateKey):null;
  if(pfx!=null)tls.createSecureContext({pfx,passphrase,minVersion:"TLSv1.2"});
  const validity=x=>[Date.parse(x.validFrom),Date.parse(x.validTo)];
  const [rf,rt]=validity(ca),[lf,lt]=validity(leaf);
  if(!Number.isSafeInteger(now)||!ca.ca||leaf.ca||!ca.verify(ca.publicKey)||!leaf.checkIssued(ca)||
     !leaf.verify(ca.publicKey)||(key&&!leaf.checkPrivateKey(key))||leaf.checkIP(address)!==address||
     leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.1')!==true||
     now<rf||now<lf||now>=rt||now>=lt||lt>rt||
     rt-rf>31*24*HOUR||lt-lf>8*24*HOUR)throw Error('LAN_CERTIFICATE_NOT_APPROVED');
  return Object.freeze({issuerFingerprint:ca.fingerprint256,certificateFingerprint:leaf.fingerprint256,expiresAt:lt});
 }catch{throw Error('LAN_CERTIFICATE_NOT_APPROVED');}
}
function createLanPreview({uiDir,address,port=3848,root,certificate,privateKey,pfx,passphrase,isAuthorized,now=Date.now,interfaces}={}){
 if(typeof isAuthorized!=='function'||isAuthorized()!==true)throw Error('LAN_AUTHORITY_REQUIRED');
 if(!Number.isInteger(port)||port<0||port>65535)throw Error('INVALID_PORT');
 const subnet=network(address,interfaces),cert=verifyPilotCertificate({address,root,certificate,privateKey,pfx,passphrase,now:now()});
 const ui=loadLocalUi(uiDir);let stopped=false,ready=false;
 const sockets=new Set();
 const allowed=()=>!stopped&&now()<cert.expiresAt&&isAuthorized()===true;
 const server=https.createServer({...(pfx?{pfx,passphrase}:{key:privateKey,cert:certificate}),minVersion:'TLSv1.2'},(req,res)=>{
  function deny(status){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify({error:status===403?'LAN_ACCESS_DENIED':'NOT_FOUND'}));}
  try{
   if(!ready||!allowed()||!subnet.contains(req.socket.remoteAddress))return deny(403);
   const info=server.address(),url=new URL('https://'+address+':'+info.port);
   if(req.headers.host!==url.host||(req.headers.origin!==undefined&&req.headers.origin!==url.origin))return deny(403);
   if(!ui.matches(req))return deny(404);
   return ui.serve(req,res);
  }catch{if(!res.headersSent)deny(403);else res.destroy();}
 });
 server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 server.maxConnections=32;server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=3000;
 return Object.freeze({certificate:cert,
  async listen(){
   if(!allowed())throw Error('LAN_AUTHORITY_REQUIRED');
   await new Promise((resolve,reject)=>{
    const onError=e=>reject(e);server.once('error',onError);
    server.listen(port,address,()=>{server.removeListener('error',onError);resolve();});
   });
   try{
    // A real handshake checks the PFX key and that the exact expected leaf
    // is presented, before any HTTP response can deliver even static assets.
    await new Promise((resolve,reject)=>{
     const socket=tls.connect({host:address,port:server.address().port,ca:root,rejectUnauthorized:true,
      checkServerIdentity:(_name,peer)=>tls.checkServerIdentity(address,peer)||
       (peer.fingerprint256!==cert.certificateFingerprint?Error('LAN_CERTIFICATE_NOT_APPROVED'):undefined)});
     socket.once('error',reject);socket.setTimeout(5000,()=>socket.destroy(Error('LAN_TLS_TIMEOUT')));
     socket.once('secureConnect',()=>{socket.destroy();resolve();});
    });
    if(!allowed())throw Error('LAN_AUTHORITY_REQUIRED');
    ready=true;
    return {url:'https://'+address+':'+server.address().port+'/',...cert};
   }catch(e){await this.close();throw e;}
  },
  close(){stopped=true;ready=false;return new Promise((resolve,reject)=>{
   for(const socket of sockets)socket.destroy();
   if(!server.listening)return resolve();
   server.close(err=>err?reject(err):resolve());
  });}
 });
}
module.exports={privateIp,network,verifyPilotCertificate,createLanPreview};
