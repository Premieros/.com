import { expect, it } from 'vitest';
import { redactOperationalEvent } from '@/lib/operationalTelemetry';

it('retains only static code positions and drops user, URLs, messages, headers and breadcrumbs', () => {
  const raw = {
    event_id: 'abc',
    user: { email: 'private@example.test' },
    request: { url: 'https://premier.example/#/qr/branch-token', headers: { authorization: 'secret' } },
    breadcrumbs: [{ message: 'order placed', data: { receipt: 123 } }],
    exception: { values: [{
      value: 'unexpected customer data',
      stacktrace: { frames: [
        { filename: 'https://premier.example/assets/App-abc.js?token=secret#order', lineno: 4, colno: 8 },
        { filename: 'https://third-party.example/assets/Vendor.js', lineno: 99 },
      ] },
    }] },
  };
  const event = redactOperationalEvent(raw, 'https://premier.example', 'react_boundary');
  expect(event.exception.values[0].stacktrace.frames).toEqual([
    { filename: '/assets/App-abc.js', lineno: 4, colno: 8, in_app: true },
  ]);
  expect(JSON.stringify(event)).not.toMatch(/private|secret|token|order placed|unexpected customer|third-party/);
});
