'use strict';
// Framework-neutral HTTPS request boundary for an explicitly enabled pilot.
// The host MUST construct Request.url from its trusted HTTPS listener/route,
// not a client-controlled Host or Forwarded header. No listener/deploy here.
const PREFIX='/api/local-hub/v1/';
const MAX_BODY=4096;
const exact=(obj,fields)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
 Object.keys(obj).length===fields.length&&fields.every(f=>Object.hasOwn(obj,f));
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{3,80}$/.test(v);
const responses=new Map([
 ['INVALID_HUB_LINK_PROOF',400],['INVALID_HUB_LINK_REQUEST',400],['HUB_LINK_ALREADY_STARTED',409],
 ['HUB_LINK_UNKNOWN_OR_EXPIRED',409],['HUB_LINK_ALREADY_USED',409],['HUB_LINK_REPLAY',409],
 ['HUB_LINK_CAPACITY_OR_KEY_PENDING',429],['HUB_LINK_RATE_LIMIT',429],['HUB_CENTRALLY_SUSPENDED',409],['HUB_MAINTENANCE_DISABLED',404],['HUB_MAINTENANCE_DENIED',403],['HUB_MAINTENANCE_REPLAY',409],
 ['HUB_MAINTENANCE_RATE_LIMIT',429],['HUB_MAINTENANCE_AUTHORITY_UNAVAILABLE',503],
 ['HUB_RENEWAL_NOT_DUE',409],['INVALID_HUB_MAINTENANCE_PROOF',400],
 ['PILOT_ACCESS_DENIED',403],['INVALID_BRANCH_SCOPE',400],['INVALID_ENROLLMENT_REQUEST',400],
 ['INVALID_ENROLLMENT_ENCODING',400],['INVALID_ENROLLMENT_PUBLIC_KEY',400],
 ['INVALID_PAIRING_DECISION',400],['INVALID_REVOCATION_REQUEST',400],
 ['ENROLLMENT_CHALLENGE_UNKNOWN',409],['ENROLLMENT_CHALLENGE_EXPIRED_OR_USED',409],
 ['ENROLLMENT_ACTOR_MISMATCH',403],['ENROLLMENT_PROOF_INVALID',403],
 ['HUB_REPLACEMENT_REQUIRES_REVIEW',409],['HUB_KEY_ALREADY_BOUND',409],
 ['HUB_NOT_REGISTERED',409],['HUB_LEASE_EXPIRED',409],
 ['DEVICE_KEY_ALREADY_BOUND_OR_REVOKED',409],['DEVICE_NOT_REGISTERED',409],['USER_NOT_REGISTERED',409],
 ['PAIRING_DENIED',403],['PAIRING_ALREADY_DECIDED',409],['PAIRING_UNKNOWN_EXPIRED_OR_MISMATCH',409],
 ['TOO_MANY_PENDING_CHALLENGES',429],['PAIRING_CAPACITY_REQUIRES_REVIEW',429],
 ['DEVICE_CAPACITY_REQUIRES_REVIEW',409],['PREMIER_AUTHORITY_UNAVAILABLE',503],
 ['INVALID_REQUEST_JSON',400],['REQUEST_BODY_TOO_LARGE',413]
]);
function response(status,data){
 return new Response(JSON.stringify(data),{status,headers:{
   'content-type':'application/json; charset=utf-8','cache-control':'no-store, private',
   'x-content-type-options':'nosniff','referrer-policy':'no-referrer'
 }});
}
async function readBody(request){
 const len=request.headers.get('content-length');
 if(len!==null&&(!/^\d+$/.test(len)||Number(len)>MAX_BODY))throw Error('REQUEST_BODY_TOO_LARGE');
 if(!request.body)throw Error('INVALID_REQUEST_JSON');
 const reader=request.body.getReader();let size=0;const chunks=[];
 try{
  while(true){
   const {value,done}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>MAX_BODY){await reader.cancel();throw Error('REQUEST_BODY_TOO_LARGE');}
   chunks.push(Buffer.from(value));
  }
 }finally{reader.releaseLock();}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
 catch{throw Error('INVALID_REQUEST_JSON');}
}
function createPilotApi({enabled=false,maintenanceEnabled=false,linkEnabled=false,origin,issuer}={}){
 if(enabled!==true)return async()=>response(404,{error:'LOCAL_HUB_PILOT_DISABLED'});
 const target=new URL(origin);
 if(target.protocol!=='https:'||target.origin!==origin||!issuer)throw Error('PILOT_HTTPS_CONFIG_REQUIRED');
 const routeNames=new Set(['begin','complete','admin/status','admin/decide','admin/revoke','hub/revocations','hub/maintenance','hub/link','admin/link/inspect','admin/link/approve']);
 return async function handle(request){
  const url=new URL(request.url),route=url.pathname.slice(PREFIX.length);
  if(url.origin!==origin||url.search||!url.pathname.startsWith(PREFIX)||!routeNames.has(route))return response(404,{error:'LOCAL_HUB_ROUTE_NOT_FOUND'});
  if(request.method!=='POST')return response(405,{error:'LOCAL_HUB_POST_REQUIRED'});
  // All browser calls are same-origin, bearer-authenticated and no-store.
  // A native client uses the same configured origin but still needs valid JWT.
  if(request.headers.get('origin')!==origin)return response(403,{error:'ORIGIN_FORBIDDEN'});
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
   return response(415,{error:'JSON_REQUIRED'});
  const auth=request.headers.get('authorization')||'';
  // The sole no-JWT route requires a device-key-signed, origin-bound proof
  // and explicit activation separate from the manager API.
  if(route==='hub/link'){
   if(linkEnabled!==true||typeof issuer.linkDevice!=='function')return response(404,{error:'HUB_LINK_DISABLED'});
   if(auth)return response(400,{error:'HUB_LINK_BEARER_FORBIDDEN'});
   try{
    const input=await readBody(request);
    if(input?.origin!==origin)return response(403,{error:'ORIGIN_FORBIDDEN'});
    return response(200,await issuer.linkDevice(input));
   }catch(e){const status=responses.get(e?.message);return response(status||503,{error:status?e.message:'LOCAL_HUB_RESULT_UNCONFIRMED'});}
  }
  if(route==='hub/maintenance'){
   if(maintenanceEnabled!==true||typeof issuer.maintenance!=='function')return response(404,{error:'HUB_MAINTENANCE_DISABLED'});
   if(auth)return response(400,{error:'HUB_MAINTENANCE_BEARER_FORBIDDEN'});
   try{
    const input=await readBody(request);
    if(input?.origin!==origin)return response(403,{error:'ORIGIN_FORBIDDEN'});
    return response(200,await issuer.maintenance(input));
   }catch(e){const status=responses.get(e?.message);return response(status||503,{error:status?e.message:'LOCAL_HUB_RESULT_UNCONFIRMED'});}
  }
  if(auth.length>16400||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(auth))
   return response(401,{error:'ONLINE_SESSION_REQUIRED'});
  const session=auth.slice(7);
  try{
   const input=await readBody(request);
   if(route==='admin/link/inspect'||route==='admin/link/approve'){
    if(linkEnabled!==true)return response(404,{error:'HUB_LINK_DISABLED'});
    if(!exact(input,route.endsWith('inspect')?['branchId','code']:['branchId','code','fingerprint']))
      return response(400,{error:'INVALID_HUB_LINK_REQUEST'});
    return response(200,route.endsWith('inspect')?await issuer.inspectLink(session,{...input,origin}):await issuer.approveLink(session,{...input,origin}));
   }
   if(route==='begin')return response(200,await issuer.begin(session,input));
   if(route==='complete')return response(200,await issuer.complete(session,input));
   if(route==='admin/decide')return response(200,await issuer.decidePairing(session,input));
   if(route==='admin/revoke'){
    const r=await issuer.revoke(session,input);
    // Central revocation is recorded, not equivalent to delivery to an offline
    // hub. Do not expose signed snapshots in the admin UI response.
    return response(200,{revoked:r.revoked,deliveryPending:r.deliveryPending??true,...(r.suspended===true?{suspended:true}:{})});
   }
   if(!exact(input,['branchId'])||!id(input.branchId))return response(400,{error:'INVALID_BRANCH_SCOPE'});
   if(route==='hub/revocations')return response(200,{revocations:await issuer.refreshRevocations(session,input.branchId)});
   const status=await issuer.status(session,input.branchId);
   const pairings=await issuer.listPairings(session,input.branchId);
   return response(200,{status,pairings});
  }catch(e){
   const status=responses.get(e?.message);
   // Never send stack traces, database errors, raw JWTs, or key material.
   return response(status||503,{error:status?e.message:'LOCAL_HUB_RESULT_UNCONFIRMED'});
  }
 };
}
module.exports={createPilotApi};
