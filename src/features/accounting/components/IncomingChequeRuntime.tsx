import { useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useCan } from '@/lib/permissions';
import { useBranchScope } from '@/lib/branchScope';
import { createScopedChequeRpc } from '../services/incomingChequeRpc';
import type { ChequeSession } from '../services/incomingChequeBrowser';
import { IncomingChequeRegister } from './IncomingChequeRegister';
import { IncomingChequeSetupPanel } from './IncomingChequeSetupPanel';

export type IsolatedChequeRuntimeConfig = { projectUrl: string; publishableKey: string; enableSetup?: boolean };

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
    can('accounts.view') && can('sales.view') && can('customers.view') && can('accounting.reconciliation.manage');
  const active = useRef<{session:ChequeSession;projectUrl:string;publishableKey:string}|null>(null);
  // A layout-effect snapshot changes before interaction or passive fetches.
  // Revoke access on unmount, logout, branch switch or permission loss.
  useLayoutEffect(() => {
    active.current = allowed && actorId && branchId && token ? {session:{actorId,branchId,accessToken:token},projectUrl:config.projectUrl,publishableKey:config.publishableKey} : null;
    return () => { active.current = null };
  }, [allowed, actorId, branchId, token, config.projectUrl, config.publishableKey]);

  const runtime = useMemo(() => {
    if(!allowed || !actorId || !branchId) return null;
    try {
      const projectUrl=config.projectUrl,publishableKey=config.publishableKey;
      const current = () => active.current?.projectUrl===projectUrl && active.current.publishableKey===publishableKey ? active.current.session : null;
      return createScopedChequeRpc({actorId,branchId},{
        projectUrl, publishableKey,
        currentScope: current,
        authenticatedSession: async signal => signal.aborted ? null : current(),
      });
    } catch { return null; }
  }, [allowed, actorId, branchId, config.projectUrl, config.publishableKey]);
  if(!allowed) return null;
  if(!runtime) return <p role="alert">{lang==='ar'?'تعذر تهيئة اتصال الشيكات الآمن.':'Could not configure the secure cheque connection.'}</p>;
  // Fresh component scope on actor/branch/config switch; the old transport
  // independently rejects any delayed response across actor/branch changes.
  const setupAllowed=config.enableSetup===true&&can('accounts.manage')&&can('accounting.journal.post');
  return <ScopedRuntime key={JSON.stringify([actorId,branchId,config.projectUrl,setupAllowed])}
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
