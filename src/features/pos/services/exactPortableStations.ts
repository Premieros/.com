import { rpc } from '@/api/rpc';
export type ExactStation = {id:string; code:string; nameAr:string; nameEn:string; pending?:number; station:'kitchen'|'bar'};
export type ExactStationConfig = {version:1;enabled:boolean;stations:ExactStation[]};
export async function fetchExactStations(branchId:string):Promise<ExactStationConfig|null> {
  const {data,error}=await rpc<ExactStationConfig>('desktop_portable_exact_station_list',{p_branch_id:branchId});
  if(error?.code==='PGRST202'||error?.code==='42883')return null;
  if(error||data?.version!==1||!Array.isArray(data.stations))throw Error(error?.code||'EXACT_STATION_CONFIG_UNAVAILABLE');
  return data;
}
export function exactRouteKey(id:string):string { return 'station:'+id.toLowerCase(); }
