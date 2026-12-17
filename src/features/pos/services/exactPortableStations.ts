import { exactPrint, type ExactStationConfig } from '@/api/domains/exactPrint';
export type { ExactStationConfig } from '@/api/domains/exactPrint';
export async function fetchExactStations(branchId:string):Promise<ExactStationConfig|null> {
  const {data,error}=await exactPrint.list({p_branch_id:branchId});
  if(error?.code==='PGRST202'||error?.code==='42883')return null;
  if(error||data?.version!==1||!Array.isArray(data.stations))throw Error(error?.code||'EXACT_STATION_CONFIG_UNAVAILABLE');
  return data;
}
export function exactRouteKey(id:string):string { return 'station:'+id.toLowerCase(); }
