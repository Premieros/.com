import { describe,expect,it } from 'vitest';import {canonicalTelemetryPage,safeTelemetryCode,telemetryMessageKey,safeTelemetryMessageKey,resolveVisibleTelemetryCode} from '@/lib/controlCenterTelemetry';
describe('Control Center safe telemetry mapping',()=>{
 it('counts canonical pages only and strips POS entity IDs',()=>{
  expect(canonicalTelemetryPage('/pos/12345678-1234-1234-1234-123456789abc')).toBe('/pos');
  expect(canonicalTelemetryPage('/reports')).toBe('/reports');
  expect(canonicalTelemetryPage('/pos/private-customer-name')).toBeNull();
  expect(canonicalTelemetryPage('/reports?customer=private')).toBeNull();
  expect(canonicalTelemetryPage('/login')).toBeNull();
 });
 it('sends only bounded symbolic codes and never arbitrary messages',()=>{
  expect(safeTelemetryCode({code:'57014',message:'private user data'})).toBe('SQLSTATE_57014');
  expect(safeTelemetryCode({code:'PERMISSION_DENIED'})).toBe('PERMISSION_DENIED');
  expect(safeTelemetryCode(new Error('Failed to fetch'))).toBe('NETWORK_TIMEOUT');
  expect(safeTelemetryCode('secret key customer data')).toBe('UNCLASSIFIED');
 });
});
import catalog from '@/lib/controlCenterMessageCatalog.json';
import {userFacingErrorMessage} from '@/lib/userFacingError';
it('catalog exactly matches visible normalized static messages and rejects arbitrary text or variant',()=>{
 for(const [key,entry] of Object.entries(catalog)){
  for(const lang of ['ar','en'] as const){
   const visible=userFacingErrorMessage(entry.input,lang);
   expect(visible).toBe(entry[lang]);
   const code=safeTelemetryCode(entry.input);
   expect(telemetryMessageKey(code,visible)).toBe(key+':'+lang);
   expect(safeTelemetryMessageKey(code,key+':'+lang)).toBe(key+':'+lang);
   expect(telemetryMessageKey(code,visible+' private customer')).toBe('UNAVAILABLE');
  }
 }
 expect(safeTelemetryMessageKey('TIMEOUT_ERROR','PERMISSION_DENIED:ar')).toBe('UNAVAILABLE');
 expect(safeTelemetryMessageKey('TIMEOUT_ERROR','__proto__:ar')).toBe('UNAVAILABLE');
 expect(telemetryMessageKey('UNCLASSIFIED','بيانات عميل خاصة')).toBe('UNAVAILABLE');
});

it('classifies exact Arabic and English already-localized closed-order guards without leaking text',()=>{
 for(const lang of ['ar','en'] as const){
  const visible=catalog.ORDER_CLOSED[lang];
  expect(safeTelemetryCode(visible)).toBe('ORDER_CLOSED');
  expect(resolveVisibleTelemetryCode(visible,'toast_error',visible)).toBe('ORDER_CLOSED');
  expect(telemetryMessageKey('ORDER_CLOSED',visible)).toBe('ORDER_CLOSED:'+lang);
  expect(safeTelemetryCode(visible+' private customer')).toBe('UNCLASSIFIED');
  expect(resolveVisibleTelemetryCode({message:visible},'toast_error',visible)).toBe('ORDER_CLOSED');
 }
});
it('preserves explicit safe code, refuses conflicting/unknown or ambiguous catalog text, and keeps boundary semantics',()=>{
 const closed=catalog.ORDER_CLOSED.ar;
 expect(resolveVisibleTelemetryCode({code:'PERMISSION_DENIED'},'toast_error',closed)).toBe('PERMISSION_DENIED');
 expect(telemetryMessageKey('PERMISSION_DENIED',closed)).toBe('UNAVAILABLE');
 for(const lang of ['ar','en'] as const){
  const ambiguous=catalog.TIMEOUT_TEXT[lang];
  expect(safeTelemetryCode(ambiguous)).toBe('UNCLASSIFIED');
  expect(resolveVisibleTelemetryCode('unclassified private context','toast_error',ambiguous)).toBe('UNCLASSIFIED');
 }
 expect(resolveVisibleTelemetryCode('statement timeout','toast_error',catalog.TIMEOUT_TEXT.ar)).toBe('TIMEOUT_ERROR');
 expect(resolveVisibleTelemetryCode('private data','toast_error','unknown private data')).toBe('UNCLASSIFIED');
 expect(resolveVisibleTelemetryCode('private data','react_boundary',closed)).toBe('CLIENT_EXCEPTION');
 expect(resolveVisibleTelemetryCode('ORDER_CLOSED:ar','toast_error','ORDER_CLOSED:ar')).toBe('UNCLASSIFIED');
});

it('preserves a known RPC error field without exporting permission or business detail',()=>{
 const result={success:false,error:'PERMISSION_DENIED',detail:'PERMISSION_DENIED: pos.send_kitchen'};
 const visible=userFacingErrorMessage(result,'ar');
 expect(visible).not.toBe(catalog.PERMISSION_DENIED.ar);
 expect(safeTelemetryCode(result)).toBe('PERMISSION_DENIED');
 expect(resolveVisibleTelemetryCode(result,'toast_error',visible)).toBe('PERMISSION_DENIED');
 expect(telemetryMessageKey('PERMISSION_DENIED',visible)).toBe('UNAVAILABLE');
 expect(safeTelemetryCode({success:false,error:'ORDER_CLOSED'})).toBe('ORDER_CLOSED');
 expect(safeTelemetryCode({code:'57014',error:'PERMISSION_DENIED'})).toBe('SQLSTATE_57014');
 expect(safeTelemetryCode({code:'ORDER_CLOSED',error:'PERMISSION_DENIED'})).toBe('ORDER_CLOSED');
 expect(safeTelemetryCode({code:'UNRECOGNIZED',error:'PERMISSION_DENIED'})).toBe('UNCLASSIFIED');
 expect(safeTelemetryCode({error:'PERMISSION_DENIED customer private'})).toBe('UNCLASSIFIED');
 expect(safeTelemetryCode({error:'arbitrary private data',detail:'ORDER_CLOSED'})).toBe('UNCLASSIFIED');
});
