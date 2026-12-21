'use strict';
// Packaged ONLY in the separate local test application. Never disable TLS
// verification, install a CA system-wide, follow redirects, or accept a
// different origin. The lab issuer and its public CA are local to Windows.
const https=require('node:https'),crypto=require('node:crypto');
const ORIGIN='https://127.0.0.1:3947';
function createLabLoopbackFetch(root,pin){
 const ca=new crypto.X509Certificate(root);
 if(!ca.ca||!ca.verify(ca.publicKey)||ca.fingerprint256!==pin||
    Date.now()<Date.parse(ca.validFrom)||Date.now()>=Date.parse(ca.validTo))throw Error('LAB_CA_NOT_APPROVED');
 return async (url,options={})=>{
  const u=new URL(url);
  if(u.origin!==ORIGIN||u.search||u.hash||!['/api/local-hub/v1/hub/link','/api/local-hub/v1/hub/maintenance'].includes(u.pathname)||
     options.method!=='POST'||typeof options.body!=='string'||Buffer.byteLength(options.body)>4096)throw Error('LAB_ORIGIN_REQUIRED');
  return new Promise((resolve,reject)=>{
   const req=https.request(u,{method:'POST',headers:options.headers,ca:ca.toString(),rejectUnauthorized:true,agent:false,signal:options.signal},res=>{
    const chunks=[];let size=0;
    res.on('error',reject);
    res.on('data',c=>{size+=c.length;if(size>256*1024){res.destroy(Error('LAB_RESPONSE_TOO_LARGE'));return;}chunks.push(c);});
    res.on('end',()=>{
     try{resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:{'content-type':res.headers['content-type']||'application/json'}}));}catch(e){reject(e);}
    });
   });req.on('error',reject);req.setTimeout(12000,()=>req.destroy(Error('LAB_TIMEOUT')));req.end(options.body);
  });
 };
}
module.exports={createLabLoopbackFetch,ORIGIN};
