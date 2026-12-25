import {createContext,useEffect,useMemo,useState} from 'react';
import {rpc} from '@/api/rpc';
import {useAuth} from '@/context/AuthContext';
import {useBranchScope} from '@/lib/branchScope';

// Trusted release configuration, never read from URL or local storage.
export const OrganizationAddonsEnabledContext=createContext(false);

const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const record=(v:unknown):Record<string,unknown>=>{
  if(!v||typeof v!=='object'||Array.isArray(v))throw Error('INVALID_ADDON_RESPONSE');
  return v as Record<string,unknown>;
};
export type AddonAvailability={feature_key:string;branch_id:string;admitted:boolean;enabled:boolean};
export type AddonCatalogRow=AddonAvailability&{name_ar:string;name_en:string;branch_name:string;active:boolean};
function availability(v:unknown):AddonAvailability{
  const r=record(v);
  if(typeof r.feature_key!=='string'||!/^\w{1,80}$/.test(r.feature_key)||!uuid(r.branch_id)||
    typeof r.admitted!=='boolean'||typeof r.enabled!=='boolean'||(r.enabled&&!r.admitted))
    throw Error('INVALID_ADDON_RESPONSE');
  return {feature_key:r.feature_key,branch_id:r.branch_id,admitted:r.admitted,enabled:r.enabled};
}
function unique(rows:AddonAvailability[]){
  const keys=rows.map(r=>r.feature_key+':'+r.branch_id);
  if(new Set(keys).size!==keys.length)throw Error('INVALID_ADDON_RESPONSE');
}
export function parseBranchAddons(value:unknown,branches:string[],requiredFeature:string){
  const r=record(value);
  if(!Array.isArray(r.rows)||!branches.length||!branches.every(uuid))throw Error('INVALID_ADDON_RESPONSE');
  const rows=r.rows.map(availability);unique(rows);
  const expected=new Set(branches);
  if(rows.some(row=>!expected.has(row.branch_id))||
    rows.filter(row=>row.feature_key===requiredFeature).length!==expected.size)throw Error('INVALID_ADDON_RESPONSE');
  return rows;
}
export function parseOrgAddons(value:unknown,organizationId:string):AddonCatalogRow[]{
  const result=record(value);
  if(result.organization_id!==organizationId||!Array.isArray(result.rows))throw Error('INVALID_ADDON_RESPONSE');
  const rows=result.rows.map(v=>{
    const row=record(v);const state=availability(v);
    if(typeof row.name_ar!=='string'||typeof row.name_en!=='string'||typeof row.branch_name!=='string'||
      typeof row.active!=='boolean'||(state.enabled&&!row.active))throw Error('INVALID_ADDON_RESPONSE');
    return {...state,name_ar:row.name_ar,name_en:row.name_en,branch_name:row.branch_name,active:row.active};
  });unique(rows);return rows;
}
export const getOrgAddons=async(id:string)=>{
  const {error,data}=await rpc('get_organization_addon_catalog',{p_organization_id:id});
  if(error)throw Error(error.message);return parseOrgAddons(data,id);
};
export const setOrgAddon=async(id:string,row:AddonCatalogRow,enabled:boolean)=>{
  const {error,data}=await rpc('set_organization_branch_addon',{p_organization_id:id,p_branch_id:row.branch_id,p_feature_key:row.feature_key,p_enabled:enabled});
  if(error)throw Error(error.message);
  const ack=record(data);
  if(ack.organization_id!==id||ack.branch_id!==row.branch_id||ack.feature_key!==row.feature_key||ack.enabled!==enabled)throw Error('INVALID_ADDON_RESPONSE');
};
export function useScopedBranchAddons(feature:string){
  const {user,session,loading}=useAuth();const scope=useBranchScope();
  const key=scope.selectedBranchIds.slice().sort().join(',');
  const ids=useMemo(()=>key?key.split(','):[],[key]);
  const actor=user?.id;
  const allowed=!!actor&&session?.user.id===actor&&!loading&&!scope.loading&&ids.length>0;
  const binding=useMemo(()=>allowed?{actor,key,feature}:null,[allowed,actor,key,feature]);
  const [done,setDone]=useState<{binding:typeof binding;rows:AddonAvailability[]|null}|null>(null);
  const [revision,retry]=useState(0);
  useEffect(()=>{
    if(!binding)return;
    let ignore=false;
    setDone(null);
    void rpc('get_branch_addon_availability',{p_branch_ids:ids}).then(({data,error})=>{
      if(error)throw Error(error.message);
      const rows=parseBranchAddons(data,ids,feature);
      if(!ignore)setDone({binding,rows});
    }).catch(()=>{if(!ignore)setDone({binding,rows:null})});
    return()=>{ignore=true};
  },[binding,ids,feature,revision]);
  return {loading:!binding||done?.binding!==binding,rows:done?.binding===binding?done.rows:null,
    actionBranch:scope.actionBranchId,retry:()=>{setDone(null);retry(n=>n+1)}};
}
