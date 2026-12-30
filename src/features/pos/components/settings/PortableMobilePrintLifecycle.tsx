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

/** Only the signed-in Windows session consumes queued jobs. Exact-station
 * Windows sends also use the durable queue. Claims are never automatically reassigned. */
export function PortableMobilePrintLifecycle() {
  const branch=useBranchFilter(),{user,session}=useAuth(),can=useCan(),location=useLocation();
  const {show}=useToast();
  const bridge=portableBridge();
  useEffect(()=>{
    if(!bridge||!branch||!user?.id||!session?.access_token||!can('pos.view')||!can('pos.print_kitchen')
      ||!staffPath.test(location.pathname)||publicPath.test(location.pathname))return;
    let stopped=false,timer=0,checkedAt=0,running=false,wakePending=false,wakeAllowed=false;
    let config:ExactStationConfig|null=null;
    const invalidate=()=>{checkedAt=0;};
    window.addEventListener('premier-exact-print-routes-changed',invalidate);
    const current=()=>!stopped&&getActiveBranchId()===branch;
    function wake(event:Event) {
      const detail=(event as CustomEvent<{branchId?:string}>).detail;
      if(bridge!.version<3||!current()||detail?.branchId!==branch)return;
      if(running){wakePending=true;return;}
      if(!config?.enabled||!wakeAllowed)return;
      window.clearTimeout(timer);
      timer=window.setTimeout(()=>void poll(),0);
    }
    window.addEventListener('premier-exact-print-local-queued',wake);
    async function poll() {
      if(stopped||running)return;
      running=true;
      let safeWake=false;
      try {
        if(bridge!.version>=3&&Date.now()-checkedAt>20000){
          config=await fetchExactStations(branch!);checkedAt=Date.now();
        }
        if(config?.enabled){
          if(!current())return;
          const prepared=new Map<string,{scope:Awaited<ReturnType<typeof portableScope>>;printerName:string}>();
          const saved=await bridge!.configuredStationIds?.(await portableScope(branch!,'kitchen'));
          if(!saved?.success)return;
          const known=new Set(saved.stationIds||[]);
          const entries=config.stations.filter(s=>known.has(s.id.toLowerCase()));
          for(const station of entries){
            if(!current())return;
            const scope=await portableScope(branch!,station.station,station.id);
            const verified=await bridge!.resolve(scope);
            if(verified.success&&verified.route)prepared.set(station.id,{scope,printerName:verified.route.name});
          }
          if(!prepared.size||!current())return;
          const {data,error}=await exactPrint.claim({
            p_branch_id:branch,p_station_ids:[...prepared.keys()],
          });
          if(error)return;
          if(!data?.job){safeWake=data?.success===true;return;}
          const job=data.job;
          const target=prepared.get(job.stationId);
          let outcome:'accepted'|'failed'|'unknown'='unknown';
          if(current()&&job.branchId===branch&&target&&job.template?.kind==='kitchen'){
            try {
              const result=await bridge!.print({...target.scope,printerName:target.printerName,
                ticketId:'exact-mobile:'+job.id,html:buildFixedThermalTemplateHtml(job.template),nativeProgressUi:false});
              outcome=result.success&&result.state==='accepted'?'accepted':result.state==='failed'?'failed':'unknown';
            } catch { /* A lost response never requeues an exact job. */ }
          }
          const ack=await exactPrint.ack({
            p_branch_id:branch,p_job_id:job.id,p_claim_id:job.claimId,p_outcome:outcome,
          });
          safeWake=outcome==='accepted'&&!ack.error&&ack.data?.success===true;
          if(!safeWake)show(document.documentElement.dir==='rtl'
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
              html:buildFixedThermalTemplateHtml(job.template),allowManualPreview:false});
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
        running=false;
        wakeAllowed=safeWake;
        const immediate=wakePending&&safeWake&&current()&&config?.enabled;
        wakePending=false;
        if(!stopped)timer=window.setTimeout(()=>void poll(),immediate?0:3000);
      }
    }
    void poll();
    return ()=>{stopped=true;window.clearTimeout(timer);window.removeEventListener('premier-exact-print-routes-changed',invalidate);window.removeEventListener('premier-exact-print-local-queued',wake);}
  },[bridge,branch,user?.id,session?.access_token,can,location.pathname,show]);
  return null;
}
