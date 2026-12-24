import {lazy} from 'react';
import {useLanguage} from '@/context/LanguageContext';
import {Button} from '@/components/Button';
import {PageLoadFallback} from '@/components/PageProgressLoader';
import {useScopedBranchAddons} from '@/core/modules/organizationAddons';
import {pilotFinanceConfig,useIncomingChequePilotReads,type IsolatedIncomingChequePilot} from '../services/useIncomingChequePilotReads';

const FinanceCenterPage=lazy(()=>import('../pages/FinanceCenterPage').then(m=>({default:m.FinanceCenterPage})));
const SalesPage=lazy(()=>import('@/features/trade/pages/SalesPage').then(m=>({default:m.SalesPage})));
const PaymentsPage=lazy(()=>import('../pages/PaymentsPage').then(m=>({default:m.PaymentsPage})));

export function PilotSalesPage({pilot}:{pilot:IsolatedIncomingChequePilot}){
  const reads=useIncomingChequePilotReads(pilot,'sales');
  return <SalesPage isolatedChequePositions={reads.salePositions}/>;
}
export function PilotPaymentsPage({pilot}:{pilot:IsolatedIncomingChequePilot}){
  const reads=useIncomingChequePilotReads(pilot,'payments');
  return <PaymentsPage isolatedCollectibleInvoiceLoader={reads.collectibleInvoices}/>;
}

// Admitted but paused branches retain historical readers; never infer settings
// from stale browser storage or bypass them through embedded center tabs.
export function OrganizationAddonPage({kind}:{kind:'finance'|'sales'|'payments'}){
  const {lang}=useLanguage();
  const state=useScopedBranchAddons('incoming_cheques');
  if(state.loading)return <PageLoadFallback/>;
  if(!state.rows)return <div className="space-y-3" role="alert">
    <p>{lang==='ar'?'تعذر التحقق من إعدادات الميزات لهذا الفرع. حدّث قبل متابعة العمليات المالية.':'Could not verify branch feature availability. Refresh before proceeding with financial operations.'}</p>
    <Button onClick={state.retry}>{lang==='ar'?'إعادة المحاولة':'Retry'}</Button>
  </div>;
  const admitted=state.rows.filter(r=>r.feature_key==='incoming_cheques'&&r.admitted);
  const pilot=admitted.find(r=>r.branch_id===state.actionBranch)??admitted[0];
  if(kind==='finance')return pilot?.branch_id===state.actionBranch
    ? <FinanceCenterPage isolatedIncomingChequeRuntime={pilotFinanceConfig({branchId:pilot.branch_id,enableSetup:true})}/>
    : <FinanceCenterPage/>;
  if(kind==='sales')return pilot?<PilotSalesPage pilot={{branchId:pilot.branch_id}}/>:<SalesPage/>;
  return pilot?<PilotPaymentsPage pilot={{branchId:pilot.branch_id}}/>:<PaymentsPage/>;
}
