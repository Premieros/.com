import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useCan } from '@/lib/permissions';
import { getCloudPrintAgentBranchId } from '../../services/cloudPrint';
import { setDesktopConnectionState, shouldRetryDesktopQueueStart, supportsDesktopQueue } from '../../services/desktopPrint';

// Private staff destinations only. Unknown/public/link routes get no token.
const staffPath = /^\/(?:pos|dashboard|floor-plan|tables|order-board|sales|settings|admin|kitchen|kds|delivery|shifts)(?:\/|$)/;
const publicPath = /(?:^|\/)(?:qr|public|menu|guest|customer|order-online)(?:\/|$)/i;

export function DesktopPrintLifecycle() {
  const { user, session } = useAuth();
  const can = useCan();
  const location = useLocation();
  const [epoch,setEpoch] = useState(0);
  const serial = useRef<Promise<void>>(Promise.resolve());
  const userId = user?.id;
  const token = session?.access_token;
  const permitted = can('pos.view') && (can('pos.print_kitchen') || can('pos.receipt.print'));
  useEffect(()=>{
    if (!supportsDesktopQueue()) return;
    const refresh=()=>setEpoch(value=>value+1);
    window.addEventListener('storage',refresh);
    window.addEventListener('johns:cloud-print-agent-config',refresh);
    window.addEventListener('premier:desktop-print-enrolled',refresh);
    return ()=>{
      window.removeEventListener('storage',refresh);
      window.removeEventListener('johns:cloud-print-agent-config',refresh);
      window.removeEventListener('premier:desktop-print-enrolled',refresh);
    };
  },[]);
  useEffect(()=>{
    if (!supportsDesktopQueue()) return;
    const f2 = window.electronAPI;
    if (!f2?.startPrintQueue || !f2.stopPrintQueue) return;
    const branchId = getCloudPrintAgentBranchId();
    const path = location.pathname;
    // A route-selected branch cannot use the device's different bound branch.
    const routeBranch = new URLSearchParams(location.search).get('branchId')
      || (location.state as {branchId?:string}|null)?.branchId;
    let active = true;
    let retryTimer: number|undefined;
    let retryDelay = 1500;
    const scheduleRetry=(reason:string)=>{
      if (!active || retryTimer!==undefined || !shouldRetryDesktopQueueStart(reason)) return;
      retryTimer=window.setTimeout(()=>{
        retryTimer=undefined;
        retryDelay=Math.min(retryDelay*2,15000);
        connect();
      },retryDelay);
    };
    const connect=()=>{
      serial.current = serial.current.catch(()=>{}).then(async ()=>{
        if (!active) return;
        await f2.stopPrintQueue?.();
        if (!active || !token || !userId || !permitted || !staffPath.test(path)
          || publicPath.test(path) || (routeBranch && routeBranch!==branchId)) return;
        if (!branchId) { setDesktopConnectionState({kind:'error',error:'LOCAL_BRANCH_REQUIRED'}); return; }
        setDesktopConnectionState({kind:'starting',branchId});
        let result: {success?:boolean;error?:string}|undefined;
        try { result=await f2.startPrintQueue?.({branchId,accessToken:token}); }
        catch {
          const reason='PRINT_CONTEXT_UNAVAILABLE';
          if (active) setDesktopConnectionState({kind:'error',branchId,error:reason});
          scheduleRetry(reason);
          return;
        }
        if (!active) return;
        if (result?.success) {
          retryDelay=1500;
          setDesktopConnectionState({kind:'ready',branchId});
          return;
        }
        const reason=result?.error||'PRINT_CONTEXT_NOT_AUTHORIZED';
        setDesktopConnectionState({kind:'error',branchId,error:reason});
        scheduleRetry(reason);
      }).catch(()=>{
        const reason='PRINT_CONTEXT_UNAVAILABLE';
        if(active) setDesktopConnectionState({kind:'error',branchId,error:reason});
        scheduleRetry(reason);
      });
    };
    connect();
    return ()=>{
      active=false;
      if (retryTimer!==undefined) window.clearTimeout(retryTimer);
      setDesktopConnectionState({kind:'off'});
      // Invalidate immediately, including a currently-in-flight start handshake.
      void f2.stopPrintQueue?.().catch(()=>{});
    };
  },[location.pathname,location.search,location.state,epoch,userId,token,permitted]);
  return null;
}
