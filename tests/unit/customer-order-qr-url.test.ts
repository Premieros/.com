import { describe, expect, it } from 'vitest';
import { customerOrderQrUrl } from '@/features/qr/customerOrderQrUrl';

describe('customer order QR links', () => {
  const token = 'a'.repeat(64);

  it('uses the canonical public Premier URL and preserves the fixed token', () => {
    expect(customerOrderQrUrl('other-branch', token)).toBe(`https://premieros.pages.dev/#/qr/${token}`);
  });

  it('opens BUNKER at its own public domain even when the QR is printed from Premier', () => {
    expect(customerOrderQrUrl('d56aae83-f1b3-4153-9224-87594500368d', token)).toBe('https://bunker-egy.com/');
  });
});
