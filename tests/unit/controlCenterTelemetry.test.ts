import { describe,expect,it } from 'vitest';import {canonicalTelemetryPage,safeTelemetryCode,telemetryMessageKey,safeTelemetryMessageKey} from '@/lib/controlCenterTelemetry';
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
