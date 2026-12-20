import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { useToast } from '@/components/Toast';
import { rpc } from '@/api/rpc';
import { exactPrint } from '@/api/domains/exactPrint';
import { getActiveBranchId } from '@/lib/activeBranch';
import { portableBridge, portableScope, printPortableDocument } from '../../services/portablePrint';
import { fetchExactStations,type ExactStationConfig } from '../../services/exactPortableStations';
import { buildFixedThermalTemplateHtml, type FixedThermalTemplate } from '../../services/localPrintAgent';

type MobileJob={id:string;branchId:string;claimId:string;stationCode:string;template:FixedThermalTemplate};
const staffPath=/^\/(?:pos|dashboard|floor-plan|tables|order-board|sales|settings|admin|kitchen|kds|delivery|shifts)(?:\/|$)/;
const publicPath=/(?:^|\/)(?:qr|public|menu|guest|customer|order-online)(?:\/|$)/i;

/** Only the signed-in Windows session consumes mobile jobs. Direct Windows
 * sends never enter this queue. Claims are never automatically reassigned. */
export function PortableMobilePrintLifecycle() {
  const branch=useBranchFilter(),{user,session}=useAuth(),can=useCan(),location=useLocation();
  const {show}=useToast();
  const bridge=portableBridge();
  useEffect(()=>{
    if(!bridge||!branch||!user?.id||!session?.access_token||!can('pos.view')||(!can('pos.print_kitchen')&&!can('pos.receipt.print'))
      ||!staffPath.test(location.pathname)||publicPath.test(location.pathname))return;
    let stopped=false,timer=0,checkedAt=0;
    let config:ExactStationConfig|null=null;
    const invalidate=()=>{checkedAt=0;};
    window.addEventListener('premier-exact-print-routes-changed',invalidate);
    const current=()=>!stopped&&getActiveBranchId()===branch;
    async function poll() {
      try {
        if(!navigator.onLine||!current())return;
        if(bridge!.version>=4)await bridge!.sync?.({branchId:branch!,token:session!.access_token});
        if(!can('pos.print_kitchen')||!current())return;
        if(bridge!.version>=3&&Date.now()-checkedAt>20000){
          config=await fetchExactStations(branch!);checkedAt=Date.now();
        }
        if(config?.enabled){
          if(!current())return;
          const prepared=new Map<string,{scope:Awaited<ReturnType<typeof portableScope>>;printerName:string;admissionId?:string}>();
          const saved=await bridge!.configuredStationIds?.(await portableScope(branch!,'kitchen'));
          if(!saved?.success)return;
          const known=new Set(saved.stationIds||[]);
          const entries=config.stations.filter(s=>known.has(s.id.toLowerCase()));
          for(const station of entries){
            if(!current())return;
            const scope=await portableScope(branch!,station.station,station.id);
            const verified=await bridge!.resolve(scope);
            if(verified.success&&verified.route)prepared.set(station.id,{scope,printerName:verified.route.name,admissionId:verified.admissionId});
          }
          if(!prepared.size||!current())return;
          const {data,error}=await exactPrint.claim({
            p_branch_id:branch,p_station_ids:[...prepared.keys()],
          });
          if(error||!data?.job)return;
          const job=data.job;
          const target=prepared.get(job.stationId);
          let outcome:'accepted'|'failed'|'unknown'='unknown';
          if(current()&&job.branchId===branch&&target&&job.template?.kind==='kitchen'){
            try {
              const result=await bridge!.print({...target.scope,printerName:target.printerName,
                ticketId:'exact-mobile:'+job.id,html:buildFixedThermalTemplateHtml(job.template),
                ...(bridge!.version>=4?{ack:{mobile:{id:job.id,claimId:job.claimId,exact:true}},admissionId:target.admissionId}:{})});
              if(bridge!.version>=4&&(result.state==='pending'||result.state==='accepted'||result.state==='unknown')){
                if(current())void bridge!.sync?.({branchId:branch!,token:session!.access_token}).catch(()=>{});
                if(result.state==='pending')show('معلقة ولم تصل للطابعة','error');
                return; // native outbox owns the ack, never acknowledge a queued job as failed
              }
              outcome=result.success&&result.state==='accepted'?'accepted':result.state==='failed'?'failed':'unknown';
            } catch { /* A lost response never requeues an exact job. */ }
          }
          const ack=await exactPrint.ack({
            p_branch_id:branch,p_job_id:job.id,p_claim_id:job.claimId,p_outcome:outcome,
          });
          if(outcome!=='accepted'||ack.error||!ack.data?.success)show(document.documentElement.dir==='rtl'
            ? 'تذكرة المحطة لم تتأكد. راجع الطابعة قبل أي إعادة.'
            : 'Station ticket not confirmed. Check the printer before retrying.','error');
          return;
        }
        for(const station of ['kitchen','bar'] as const) {
          if(!current())break;
          // Do not claim anything while its exact local printer is unavailable.
          const route=await bridge!.resolve(await portableScope(branch!,station));
          if(!route.success)continue;
          const {data,error}=await rpc<{success:boolean;job:MobileJob|null}>('desktop_portable_mobile_claim',{
            p_branch_id:branch,p_station:station,
          });
          if(error||!data?.job)continue;
          const job=data.job;
          let outcome:'accepted'|'unknown'|'failed'='unknown';
          if(current()&&job.branchId===branch&&job.template?.kind==='kitchen') {
            const result=await printPortableDocument({branchId:branch!,station,key:'mobile:'+job.id,
              html:buildFixedThermalTemplateHtml(job.template),...(bridge!.version>=4?{mobileClaim:{id:job.id,claimId:job.claimId,exact:false}}:{})});
            if(bridge!.version>=4&&['pending','accepted','unknown'].includes(result.state))continue;
            outcome=result.state==='accepted'?'accepted':result.state==='failed'?'failed':'unknown';
          }
          const ack=await rpc<{success:boolean}>('desktop_portable_mobile_ack',{
            p_branch_id:branch,p_job_id:job.id,p_claim_id:job.claimId,p_outcome:outcome,
          });
          if(outcome!=='accepted'||ack.error||!ack.data?.success) {
            show(document.documentElement.dir==='rtl'
              ? 'راجع الطابعة وسجل الطباعة قبل إعادة التذكرة.'
              : 'Check the printer and print log before retrying.','error');
          }
        }
      } catch {
        // No retry of a claimed job: the database retains its uncertain state.
      } finally {
        if(!stopped)timer=window.setTimeout(()=>void poll(),3000);
      }
    }
    void poll();
    return ()=>{stopped=true;window.clearTimeout(timer);window.removeEventListener('premier-exact-print-routes-changed',invalidate);}
  },[bridge,branch,user?.id,session?.access_token,can,location.pathname,show]);
  return null;
}

