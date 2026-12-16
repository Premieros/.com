import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { useToast } from '@/components/Toast';
import { rpc } from '@/api/rpc';
import { getActiveBranchId } from '@/lib/activeBranch';
import { portableBridge, portableScope, printPortableDocument } from '../../services/portablePrint';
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
    if(!bridge||!branch||!user?.id||!session?.access_token||!can('pos.view')||!can('pos.print_kitchen')
      ||!staffPath.test(location.pathname)||publicPath.test(location.pathname))return;
    let stopped=false,timer=0;
    const current=()=>!stopped&&getActiveBranchId()===branch;
    async function poll() {
      try {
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
              html:buildFixedThermalTemplateHtml(job.template)});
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
    return ()=>{stopped=true;window.clearTimeout(timer);};
  },[bridge,branch,user?.id,session?.access_token,can,location.pathname,show]);
  return null;
}
