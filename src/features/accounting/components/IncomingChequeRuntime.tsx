import { useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useCan } from '@/lib/permissions';
import { useBranchScope } from '@/lib/branchScope';
import { createScopedChequeRpc } from '../services/incomingChequeRpc';
import type { ChequeSession } from '../services/incomingChequeBrowser';
import { IncomingChequeRegister } from './IncomingChequeRegister';
import { IncomingChequeSetupPanel } from './IncomingChequeSetupPanel';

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
  const [ready,setReady]=useState(false);
  const onReady=useCallback((value:boolean)=>setReady(value),[]);
  return <>
    {setupAllowed&&<IncomingChequeSetupPanel branch={branch} ar={ar} loaders={runtime.setup} onReady={onReady}/>}
    <IncomingChequeRegister load={runtime.load} recovery={runtime.recovery} lifecycle={runtime.lifecycle}
      receipt={!setupAllowed||ready?runtime.receipt:undefined}/>
  </>;
}
