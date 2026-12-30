import { rpc } from '../rpc';
import type { FixedThermalTemplate } from '@/features/pos/services/localPrintAgent';

export type ExactStation = {id:string;code:string;nameAr:string;nameEn:string;pending?:number;review?:number;station:'kitchen'|'bar'};
export type ExactStationConfig = {version:1;enabled:boolean;stations:ExactStation[]};
export type ExactJob = {id:string;branchId:string;stationId:string;claimId:string;template:FixedThermalTemplate};
export const exactPrint = {
  list(p: { p_branch_id: string }) {
    return rpc<ExactStationConfig>('desktop_portable_exact_station_list', p);
  },
  enable(p: { p_branch_id: string; p_station_id: string }) {
    return rpc<{success:boolean}>('desktop_portable_enable_exact_station', p);
  },
  claim(p: { p_branch_id: string; p_station_ids: string[] }) {
    return rpc<{success:boolean;job:ExactJob|null}>('desktop_portable_exact_station_claim', p);
  },
  ack(p: { p_branch_id: string; p_job_id: string; p_claim_id: string; p_outcome:'accepted'|'failed'|'unknown' }) {
    return rpc<{success:boolean}>('desktop_portable_exact_station_ack', p);
  },
};
