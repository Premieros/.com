import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
vi.hoisted(()=>{vi.stubEnv('VITE_CONTROL_CENTER_TELEMETRY','1');});
import { ToastProvider,useToast } from '@/components/Toast';
import { CONTROL_CENTER_EVENT } from '@/lib/controlCenterTelemetry';

function Fixture({message,diagnosticCode}:{message:unknown;diagnosticCode?:string}) {
 const {show}=useToast();
 return <button onClick={()=>show(message,'error',diagnosticCode)}>Emit</button>;
}
const originalLanguage=document.documentElement.lang;
afterEach(()=>{cleanup();document.documentElement.lang=originalLanguage;});
afterAll(()=>vi.unstubAllEnvs());
function capture(message:unknown,diagnosticCode?:string){
 document.documentElement.lang='en';
 const received:unknown[]=[];
 const listener=(event:Event)=>received.push((event as CustomEvent).detail);
 window.addEventListener(CONTROL_CENTER_EVENT,listener);
 try{
  render(<ToastProvider><Fixture message={message} diagnosticCode={diagnosticCode}/></ToastProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Emit'}));
  return {received,visible:screen.getByRole('alert').textContent};
 }finally{window.removeEventListener(CONTROL_CENTER_EVENT,listener);}
}
it('actual Toast keeps known RPC refusal code while emitting no role or arbitrary detail',()=>{
 const result=capture({success:false,error:'PERMISSION_DENIED',detail:'PERMISSION_DENIED: pos.send_kitchen'});
 expect(result.visible).toContain('permission');
 expect(result.received).toEqual([{code:'PERMISSION_DENIED',action:'toast_error',messageKey:'UNAVAILABLE'}]);
});
it('already localized kitchen notice preserves the exact symbolic source, not visible message',()=>{
 const visible='This user does not have Send to Kitchen permission.';
 const result=capture(visible,'PERMISSION_DENIED');
 expect(result.visible).toBe(visible);
 expect(result.received).toEqual([{code:'PERMISSION_DENIED',action:'toast_error',messageKey:'UNAVAILABLE'}]);
});
it('unknown optional source cannot export arbitrary text or classify an unknown refusal',()=>{
 const result=capture('Could not proceed with this action.','private unrestricted fixture');
 expect(result.received).toEqual([{code:'UNCLASSIFIED',action:'toast_error',messageKey:'UNAVAILABLE'}]);
});
it('unknown optional source does not suppress the previously existing technical classification',()=>{
 const result=capture(new Error('Failed to fetch'),'local unrecognized source');
 expect(result.received).toEqual([{code:'NETWORK_TIMEOUT',action:'toast_error',messageKey:'NETWORK_TEXT:en'}]);
});

it('a conflicting optional source cannot override an explicit known transport code',()=>{
 const result=capture({code:'57014',error:'PERMISSION_DENIED',detail:'ignored synthetic detail'},'ORDER_CLOSED');
 expect(result.received[0]).toEqual(expect.objectContaining({code:'SQLSTATE_57014',action:'toast_error'}));
 expect(Object.keys(result.received[0] as object).sort()).toEqual(['action','code','messageKey']);
});
