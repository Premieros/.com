import { useEffect,useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBranchScope } from '@/lib/branchScope';
import { supabase } from '@/api';
import { canonicalTelemetryPage,CONTROL_CENTER_ENABLED,CONTROL_CENTER_EVENT,safeTelemetryCode,safeTelemetryMessageKey } from '@/lib/controlCenterTelemetry';

function EnabledControlCenterTelemetry(){
 const {user,session,loading}=useAuth();
 const scope=useBranchScope();
 const {pathname}=useLocation();
 const page=canonicalTelemetryPage(pathname);
 const branch=scope.actionBranchId;
 const identity=loading||scope.loading||!session?.user?.id||!user?.is_active||session.user.id!==user.id?null:user.id;
 const busy=useRef(false);
 useEffect(()=>{
  if(!identity||!branch||!page)return;
  let stopped=false;
  const send=()=>{
   if(stopped||busy.current||document.visibilityState!=='visible'||navigator.onLine===false)return;
   busy.current=true;
   // No retry, no blocking UI: a heartbeat is never part of a sale/payment.
   void Promise.resolve().then(()=>stopped?undefined:supabase.rpc('record_control_center_presence',{p_branch_id:branch,p_page:page})).catch(()=>{}).finally(()=>{busy.current=false;});
  };
  const initial=window.setTimeout(send,4000);
  const interval=window.setInterval(send,60000);
  document.addEventListener('visibilitychange',send);
  return()=>{stopped=true;window.clearTimeout(initial);window.clearInterval(interval);document.removeEventListener('visibilitychange',send);};
 },[identity,branch,page]);
 const issueWindow=useRef({start:0,count:0});
 useEffect(()=>{
  if(!identity||!branch||!page)return;
  const listener=(event:Event)=>{
   if(navigator.onLine===false)return;
   const detail=(event as CustomEvent<{code?:unknown,action?:unknown,messageKey?:unknown}>).detail;
   if(!detail||!['toast_error','react_boundary'].includes(String(detail.action)))return;
   const now=Date.now();
   if(now-issueWindow.current.start>=60000)issueWindow.current={start:now,count:0};
   if(issueWindow.current.count>=5)return;
   issueWindow.current.count++;
   const code=safeTelemetryCode(detail.code);
   const messageKey=detail.action==='toast_error'?safeTelemetryMessageKey(code,detail.messageKey):'UNAVAILABLE';
   void Promise.resolve().then(()=>supabase.rpc('record_control_center_issue',{p_branch_id:branch,p_page:page,p_action:detail.action,p_code:code,p_message_key:messageKey})).catch(()=>{});
  };
  window.addEventListener(CONTROL_CENTER_EVENT,listener);
  return()=>window.removeEventListener(CONTROL_CENTER_EVENT,listener);
 },[identity,branch,page]);
 return null;
}
export function ControlCenterTelemetry(){return CONTROL_CENTER_ENABLED?<EnabledControlCenterTelemetry/>:null;}
