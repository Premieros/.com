'use strict';
// Read-only bridge to Premier's existing authenticated branch-management
// contract. It authorizes management/diagnostic pilot work only, deliberately
// does NOT translate settings.manage into POS, cash, or stock write rights.
const uuid = value => typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function createPremierPilotAuthority({supabaseOrigin,anonKey,pilotBranches,fetchImpl=globalThis.fetch}={}) {
  const url=new URL(supabaseOrigin);
  if(url.origin!==supabaseOrigin||url.protocol!=='https:'||
    typeof anonKey!=='string'||!anonKey||typeof fetchImpl!=='function'||!Array.isArray(pilotBranches))
    throw Error('PILOT_AUTHORITY_CONFIG_REQUIRED');
  const allowed=new Map();
  for(const entry of pilotBranches){
    if(!uuid(entry.branchId)||!uuid(entry.organizationId)||allowed.has(entry.branchId)) throw Error('INVALID_PILOT_ALLOWLIST');
    allowed.set(entry.branchId,entry.organizationId);
  }
  async function request(path,token,body){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
    try{
      const res=await fetchImpl(url.origin+path,{method:body?'POST':'GET',redirect:'error',cache:'no-store',
        signal:controller.signal,headers:{apikey:anonKey,authorization:'Bearer '+token,accept:'application/json',
          ...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
      if(res.status===401||res.status===403) return null;
      if(!res.ok) throw Error('PREMIER_AUTHORITY_UNAVAILABLE');
      return await res.json();
    }catch{throw Error('PREMIER_AUTHORITY_UNAVAILABLE');}
    finally{clearTimeout(timer);}
  }
  return async function authorizeOnline(accessToken,branchId){
    if(!uuid(branchId)||!allowed.has(branchId)||typeof accessToken!=='string'||accessToken.length>16384||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken)) return null;
    const user=await request('/auth/v1/user',accessToken);
    if(!uuid(user?.id)) return null;
    const branches=await request('/rest/v1/branches?select=id,organization_id,is_active&id=eq.'+branchId,accessToken);
    if(!Array.isArray(branches)||branches.length!==1||branches[0].id!==branchId||
      branches[0].organization_id!==allowed.get(branchId)||branches[0].is_active!==true) return null;
    // Existing RPC rechecks branch permission and settings.manage using auth.uid().
    // No service_role, client-asserted actor, role label or cached auth profile.
    const context=await request('/rest/v1/rpc/desktop_portable_print_context',accessToken,
      {p_branch_id:branchId,p_station:'cashier',p_manage:true});
    if(context?.authorized!==true||context.branchId!==branchId) return null;
    return {pilotEnabled:true,branchId,organizationId:branches[0].organization_id,userId:user.id,
      canManage:true,permissions:['hub.jobs.read','hub.receipts.read','hub.sync.read','hub.integrity.read']};
  };
}
module.exports={createPremierPilotAuthority};
