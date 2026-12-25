// Browser-compatible client proof and transport for enrolled prototype routes.
// No Supabase fallback, enrollment UI, localStorage token, or production activation.
const routes=new Set(['GET /api/v1/jobs','POST /api/v1/jobs','GET /api/v1/receipts',
 'POST /api/v1/receipts','GET /api/v1/sync/pending','GET /api/v1/sync/status','GET /api/v1/integrity']);
const encoder=new TextEncoder();
const b64url=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)))
 .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const digest=async (webCrypto,bytes)=>hex(await webCrypto.subtle.digest('SHA-256',bytes));
export async function createDeviceIdentity(webCrypto=globalThis.crypto){
 if(!webCrypto?.subtle||!webCrypto.getRandomValues)throw Error('SECURE_CONTEXT_REQUIRED');
 // Only the public key is exportable; the private key remains a CryptoKey.
 const pair=await webCrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const spki=await webCrypto.subtle.exportKey('spki',pair.publicKey);
 return Object.freeze({privateKey:pair.privateKey,publicKeySpki:b64url(spki)});
}
// Sign an online enrollment challenge only for the explicitly selected scope
// and the local browser key. The online transport/approval UI must still verify
// the central HTTPS origin; this helper never sends credentials or requests.
export async function signDeviceEnrollmentChallenge(identity,challenge,expected,
 webCrypto=globalThis.crypto,now=Date.now){
 const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{3,80}$/.test(v);
 const fields=['kind','id','organizationId','branchId','userId','publicKey','expiresAt'];
 const t=now();
 if(!webCrypto?.subtle||!challenge||Object.keys(challenge).length!==fields.length||
   !fields.every(k=>Object.hasOwn(challenge,k))||challenge.kind!=='device'||
   !id(challenge.id)||!id(challenge.organizationId)||!id(challenge.branchId)||!id(challenge.userId)||
   challenge.organizationId!==expected?.organizationId||challenge.branchId!==expected?.branchId||
   challenge.userId!==expected?.userId||challenge.publicKey!==identity?.publicKeySpki||
   !Number.isSafeInteger(t)||!Number.isSafeInteger(challenge.expiresAt)||
   challenge.expiresAt<=t||challenge.expiresAt-t>120000)
  throw Error('DEVICE_ENROLLMENT_CHALLENGE_MISMATCH');
 const key=identity.privateKey;
 if(!key||key.type!=='private'||key.extractable||key.algorithm?.name!=='ECDSA'||
   key.algorithm.namedCurve!=='P-256'||!key.usages.includes('sign'))throw Error('LOCAL_HUB_DEVICE_KEY_REQUIRED');
 const proof=encoder.encode(JSON.stringify(['premier-central-enrollment-v1',challenge.kind,challenge.id,
   challenge.organizationId,challenge.branchId,challenge.userId,challenge.publicKey,challenge.expiresAt]));
 return b64url(await webCrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,proof));
}
export function createLocalHubClient({origin,grant,privateKey,webCrypto=globalThis.crypto,
 fetchImpl=globalThis.fetch,now=Date.now,timeoutMs=10000,allowLoopbackHttp=false}={}){
 if(!webCrypto?.subtle||!webCrypto.getRandomValues||typeof fetchImpl!=='function')throw Error('SECURE_CONTEXT_REQUIRED');
 let endpoint;try{endpoint=new URL(origin);}catch{throw Error('LOCAL_HUB_ORIGIN_INVALID');}
 if(endpoint.origin!==origin||!(endpoint.protocol==='https:'||
    (allowLoopbackHttp&&endpoint.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(endpoint.hostname))))
  throw Error('LOCAL_HUB_ORIGIN_INVALID');
 if(typeof grant!=='string'||grant.length>65536||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(grant))
  throw Error('LOCAL_HUB_GRANT_REQUIRED');
 if(!privateKey||privateKey.type!=='private'||privateKey.extractable||
    privateKey.algorithm?.name!=='ECDSA'||privateKey.algorithm.namedCurve!=='P-256'||!privateKey.usages.includes('sign'))
  throw Error('LOCAL_HUB_DEVICE_KEY_REQUIRED');
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('LOCAL_HUB_TIMEOUT_INVALID');
 async function request(method,path,payload){
  if(!routes.has(method+' '+path))throw Error('LOCAL_HUB_ROUTE_NOT_SUPPORTED');
  if(method==='GET'&&payload!==undefined)throw Error('LOCAL_HUB_UNEXPECTED_BODY');
  if(method==='POST'&&(!payload||typeof payload!=='object'||Array.isArray(payload)))throw Error('LOCAL_HUB_BODY_REQUIRED');
  const text=method==='POST'?JSON.stringify(payload):'';
  const body=encoder.encode(text);
  if(body.byteLength>65536)throw Error('LOCAL_HUB_PAYLOAD_TOO_LARGE');
  const timestamp=now();
  if(!Number.isSafeInteger(timestamp)||!/^\d{13}$/.test(String(timestamp)))throw Error('LOCAL_HUB_CLOCK_INVALID');
  const nonce=b64url(webCrypto.getRandomValues(new Uint8Array(16)));
  const proof=encoder.encode(JSON.stringify(['premier-hub-request-v1',await digest(webCrypto,encoder.encode(grant)),
    method,path,await digest(webCrypto,body),timestamp,nonce]));
  const signature=await webCrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,proof);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await fetchImpl(origin+path,{
    method,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal,
    headers:{authorization:'PremierGrant '+grant,'content-type':'application/json',
     'x-premier-request-time':String(timestamp),'x-premier-request-nonce':nonce,'x-premier-request-signature':b64url(signature)},
    ...(method==='POST'?{body:text}:{})
   });
   const data=await response.json();
   return Object.freeze({status:response.status,ok:response.ok,data});
  }catch{throw Error('LOCAL_REQUEST_UNCONFIRMED');}
  finally{clearTimeout(timer);}
 }
 return Object.freeze({request});
}
