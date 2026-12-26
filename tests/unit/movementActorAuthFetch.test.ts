import {describe,it,expect,vi} from 'vitest';
import { createMovementActorAuthFetch } from '@/lib/movementActorAuthFetch';
const target='https://example.test/rest/v1/rpc/get_movement_actor_labels';
const key='public-key-example';
describe('prevent anonymous actor-label network requests',()=>{
 it('blocks missing, public-key fallback and Request-header override without contacting the server',async()=>{
  const base=vi.fn(async()=>new Response('{}'));
  const fetch=createMovementActorAuthFetch(base,key);
  for(const headers of [{},{authorization:'Bearer '+key,apikey:key},{authorization:'Bearer other-public',apikey:'other-public'}]){
   const r=await fetch(target,{method:'POST',headers});
   expect(r.status).toBe(401);expect((await r.json()).code).toBe('AUTH_REQUIRED');
  }
  const request=new Request(target,{method:'POST',headers:{authorization:'Bearer test-user-token'}});
  expect((await fetch(request,{headers:{apikey:key}})).status).toBe(401);
  expect(base).not.toHaveBeenCalled();
 });
 it('passes valid caller authorization and every unrelated route unchanged',async()=>{
  const base=vi.fn(async()=>new Response('{}'));
  const fetch=createMovementActorAuthFetch(base,key);
  const init={method:'POST',headers:{authorization:'Bearer test-user-token',apikey:key}};
  expect((await fetch(target,init)).status).toBe(200);
  expect(base).toHaveBeenCalledWith(target,init);
  const other='https://example.test/rest/v1/rpc/branch_website_photos_public';
  const publicInit={method:'POST',headers:{authorization:'Bearer '+key,apikey:key}};
  expect((await fetch(other,publicInit)).status).toBe(200);
  expect(base).toHaveBeenCalledWith(other,publicInit);
 });
});
