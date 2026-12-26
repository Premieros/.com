import { describe,expect,it } from 'vitest';import {canonicalTelemetryPage,safeTelemetryCode} from '@/lib/controlCenterTelemetry';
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