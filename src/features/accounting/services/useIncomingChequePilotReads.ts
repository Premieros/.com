import {useLayoutEffect,useMemo,useRef} from 'react';
import {useAuth} from '@/context/AuthContext';
import {useBranchScope} from '@/lib/branchScope';
import {useCan} from '@/lib/permissions';
import {nativeSupabaseConnection} from '@/lib/supabase';
import {createScopedChequeRpc} from './incomingChequeRpc';
import type {ChequeSession} from './incomingChequeBrowser';
import type {CollectibleInvoiceLoader} from './collectibleInvoiceChoices';
import type {SaleChequePositionLoader} from '@/features/trade/services/incomingChequeSalePositions';

export type IsolatedIncomingChequePilot = Readonly<{branchId:string;enableSetup?:boolean}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);

export function pilotFinanceConfig(pilot:IsolatedIncomingChequePilot) {
  return {...nativeSupabaseConnection,branchId:pilot.branchId,enableSetup:pilot.enableSetup===true};
}

// In the explicitly injected harness use canonical current-position reads
// for EVERY selected branch, including aggregate views. This also prevents
// transient fallback to legacy data when permissions or scope are loading.
// Never quietly present native paid_amount as if it included instruments.
// This hook exposes read ports only; financial mutations remain native or
// the separate scope-bound register. Server branch and permission checks
// always remain authoritative.
export function useIncomingChequePilotReads(pilot:IsolatedIncomingChequePilot,kind:'sales'|'payments'){
  const {user,session,loading}=useAuth();
  const scope=useBranchScope();const can=useCan();
  const actor=user?.id;const token=session?.access_token;
  const permitted=can('sales.view')&&(kind==='sales'||(can('accounts.view')&&can('sales.payment.receive')));
  const selected=[...new Set(scope.selectedBranchIds)].sort();
  const selectedKey=selected.join(',');
  const allowed=!!actor&&session?.user.id===actor&&!!token&&!loading&&!scope.loading&&permitted&&uuid(pilot.branchId)&&selected.length>0&&selected.every(uuid);
  // Distinct object identity for each mounted authorization epoch prevents
  // an old response from winning after a switch away and back to a branch.
  const binding=useMemo(()=>allowed&&actor?{actor,branches:new Set(selectedKey.split(',')),pilot:pilot.branchId}:null,
    [allowed,actor,selectedKey,pilot.branchId,kind]);
  const active=useRef<{binding:NonNullable<typeof binding>;token:string}|null>(null);
  useLayoutEffect(()=>{
    active.current=binding&&token?{binding,token}:null;
    return()=>{active.current=null};
  },[binding,token]);
  return useMemo(()=>{
    if(!binding){
      const unverified=async()=>{throw Error('SCOPE_CHANGED')};
      return kind==='sales'?{salePositions:unverified}:{collectibleInvoices:unverified};
    }
    const adapters=new Map<string,ReturnType<typeof createScopedChequeRpc>>();
    const scoped=(branchId:string)=>{
      const current=():ChequeSession|null=>{
        const live=active.current;
        return live&&live.binding===binding&&binding.branches.has(branchId)
          ? {actorId:binding.actor,branchId,accessToken:live.token}:null;
      };
      if(!current())throw Error('SCOPE_CHANGED');
      const found=adapters.get(branchId);if(found)return found;
      const adapter=createScopedChequeRpc({actorId:binding.actor,branchId},{
        ...nativeSupabaseConnection,currentScope:current,
        authenticatedSession:async signal=>signal.aborted?null:current()
      });
      adapters.set(branchId,adapter);return adapter;
    };
    const salePositions:SaleChequePositionLoader=async(branch,ids)=>scoped(branch).salePositions(branch,ids);
    const collectibleInvoices:CollectibleInvoiceLoader=async(branch,party,cursor)=>scoped(branch).receipt.invoices(branch,party,cursor);
    return kind==='sales'?{salePositions}:{collectibleInvoices};
  },[binding,kind]);
}
