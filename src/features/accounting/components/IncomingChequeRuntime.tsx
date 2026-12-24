import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useCan } from '@/lib/permissions';
import { useBranchScope } from '@/lib/branchScope';
import { createScopedChequeRpc } from '../services/incomingChequeRpc';
import type { ChequeSession } from '../services/incomingChequeBrowser';
import { IncomingChequeRegister } from './IncomingChequeRegister';
import { IncomingChequeSetupPanel } from './IncomingChequeSetupPanel';
import {parseChequePilotState,type ChequePilotState} from '../services/incomingChequeSetup';
import {Button} from '@/components/Button';

export type IsolatedChequeRuntimeConfig = { projectUrl: string; publishableKey: string; enableSetup?: boolean; branchId?: string };

// Only an explicit, trusted pilot injection can mount this component.
// Never infer project, credential or enablement from query strings/storage.
export function IncomingChequeRuntime({ config }: { config: IsolatedChequeRuntimeConfig }) {
  const { user, session, loading } = useAuth();
  const { lang } = useLanguage();
  const scope = useBranchScope();
  const can = useCan();
  const actorId = user?.id;
  const branchId = scope.actionBranchId;
  const token = session?.access_token;
  const allowed = !loading && !scope.loading && !!actorId && !!branchId &&
    session?.user.id === actorId && !!token && scope.selectedBranchSet.has(branchId) &&
    (!config.branchId || config.branchId===branchId) &&
    can('accounts.view') && can('sales.view') && can('customers.view') && can('accounting.reconciliation.manage');
  const setupAllowed=config.enableSetup===true&&can('accounts.manage')&&can('accounting.journal.post');
  const writeAllowed=can('accounting.journal.post')&&can('sales.payment.receive');
  const binding=useMemo(()=>allowed&&actorId&&branchId?{actorId,branchId,projectUrl:config.projectUrl,publishableKey:config.publishableKey}:null,
    [allowed,actorId,branchId,config.projectUrl,config.publishableKey,config.branchId,setupAllowed,writeAllowed]);
  const active = useRef<{session:ChequeSession;binding:NonNullable<typeof binding>}|null>(null);
  // Each authorization epoch has its own object identity. A stale transport
  // stays revoked even if switching away and back produces the same IDs.
  useLayoutEffect(() => {
    active.current = binding&&token ? {session:{actorId:binding.actorId,branchId:binding.branchId,accessToken:token},binding} : null;
    return () => { active.current = null };
  }, [binding,token]);

  const runtime = useMemo(() => {
    if(!binding) return null;
    try {
      const current = () => active.current?.binding===binding ? active.current.session : null;
      return createScopedChequeRpc({actorId:binding.actorId,branchId:binding.branchId},{
        projectUrl:binding.projectUrl, publishableKey:binding.publishableKey,
        currentScope: current,
        authenticatedSession: async signal => signal.aborted ? null : current(),
      });
    } catch { return null; }
  }, [binding]);
  if(!allowed) return null;
  if(!runtime) return <p role="alert">{lang==='ar'?'تعذر تهيئة اتصال الشيكات الآمن.':'Could not configure the secure cheque connection.'}</p>;
  // Fresh component scope on actor/branch/config switch; the old transport
  // independently rejects any delayed response across actor/branch changes.
  return <ScopedRuntime key={JSON.stringify([actorId,branchId,config.projectUrl,setupAllowed,writeAllowed])}
    branch={branchId!} ar={lang==='ar'} runtime={runtime} setupAllowed={setupAllowed}/>;
}
function ScopedRuntime({branch,ar,runtime,setupAllowed}:{branch:string;ar:boolean;runtime:ReturnType<typeof createScopedChequeRpc>;setupAllowed:boolean}){
  const [checked,setChecked]=useState<{runtime:typeof runtime;value:ChequePilotState|null}|null>(null);
  const [revision,refresh]=useState(0);
  const [checking,setChecking]=useState(true);
  const [setupReady,setSetupReady]=useState(false);
  const readiness=checked?.runtime===runtime?checked.value:null;
  const currentReadiness=useRef<ChequePilotState|null>(null);
  const onReady=useCallback((value:boolean)=>{
    setSetupReady(value);
    // A successful initial configuration gets an independent fresh state
    // read, but do not retrigger when setup is already configured.
    if(value&&currentReadiness.current?.configured===false){
      currentReadiness.current=null;setChecking(true);refresh(n=>n+1);
    }
  },[]);
  useEffect(()=>{
    let ignore=false;
    setChecking(true);
    void runtime.pilotState(branch).then(raw=>{
      if(ignore)return;
      const value=parseChequePilotState(raw,branch);
      currentReadiness.current=value;
      setChecked({runtime,value});
    }).catch(()=>{
      if(!ignore){currentReadiness.current=null;setChecked({runtime,value:null})}
    }).finally(()=>{if(!ignore)setChecking(false)});
    return()=>{ignore=true;currentReadiness.current=null};
  },[runtime,branch,revision]);
  const enabled=readiness?.enabled===true;
  const ready=enabled&&readiness?.configured===true&&!checking&&(!setupAllowed||setupReady);
  const t=(a:string,b:string)=>ar?a:b;
  return <>
    <div className="flex flex-wrap items-center gap-2" data-testid="incoming-cheque-pilot-state">
      <p role={checking?'status':!readiness?'alert':'status'}>
        {checking?t('جاري التحقق من تفعيل الشيكات…','Checking cheque availability…')
        :!readiness?t('تعذر التحقق من تفعيل الشيكات. الاستلام الجديد غير متاح.','Cheque availability unverified. New receipt unavailable.')
        :!enabled?t('استلام شيكات جديدة متوقف لهذا الفرع. السجل والتسوية متاحان.','New cheque receipts are paused for this branch. Register and settlement remain available.')
        :!readiness.configured?t('يلزم ضبط حساب الشيكات قبل الاستلام.','Configure the cheque account before receiving.')
        :t('استلام الشيكات مفعل لهذا الفرع.','Cheque receipts enabled for this branch.')}
      </p>
      <Button size="sm" variant="outline" disabled={checking} onClick={()=>{setChecking(true);refresh(n=>n+1)}}>{t('تحديث حالة الشيكات','Refresh cheque availability')}</Button>
    </div>
    {enabled&&setupAllowed&&<IncomingChequeSetupPanel branch={branch} ar={ar} loaders={runtime.setup} onReady={onReady}/>}
    <IncomingChequeRegister load={runtime.load} recovery={runtime.recovery} lifecycle={runtime.lifecycle}
      receipt={ready?runtime.receipt:undefined}/>
  </>;
}
