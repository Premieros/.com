import { describe, expect, it, vi } from 'vitest';
import { createPostgrestDedupingFetch } from '@/lib/postgrestDedupingFetch';

const url = 'https://test.invalid/rest/v1/products?branch_id=eq.branch-a';
const auth = { Authorization: 'Bearer session-a' };

describe('PostgREST read coordination', () => {
  it('coalesces identical HEAD counts, keeping different filters and sessions separate', async () => {
    const base = vi.fn(async () =>
      new Response(null, { headers: { 'content-range': '*/30' } }));
    const fetch = createPostgrestDedupingFetch(base);
    const options = { method: 'HEAD', headers: auth };
    const [first, duplicate] = await Promise.all([
      fetch(url, options),
      fetch(url, options),
      fetch(url.replace('branch-a', 'branch-b'), options),
      fetch(url, { ...options, headers: { Authorization: 'Bearer session-b' } }),
    ]);
    expect(base).toHaveBeenCalledTimes(3);
    expect(first.headers.get('content-range')).toBe('*/30');
    expect(duplicate.headers.get('content-range')).toBe('*/30');
    await fetch(url, options);
    expect(base).toHaveBeenCalledTimes(4);
  });

  it('does not reuse an older snapshot after a write and keeps cancellable reads independent', async () => {
    const base = vi.fn(async () => new Response('{}'));
    const fetch = createPostgrestDedupingFetch(base);
    await Promise.all([fetch(url), fetch(url, { method: 'PATCH' }), fetch(url), fetch(url)]);
    expect(base).toHaveBeenCalledTimes(3);
    base.mockClear();
    const controller = new AbortController();
    await Promise.all([fetch(url, { signal: controller.signal }), fetch(url)]);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('does not split an in-flight GET when a read-only HEAD starts', async () => {
    const base = vi.fn(async () => new Response());
    const fetch = createPostgrestDedupingFetch(base);
    await Promise.all([fetch(url), fetch(url, { method: 'HEAD' }), fetch(url)]);
    expect(base).toHaveBeenCalledTimes(2);
  });
});
