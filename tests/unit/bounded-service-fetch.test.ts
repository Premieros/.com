import { expect, it, vi } from 'vitest';
import { createBoundedServiceFetch } from '@/lib/boundedServiceFetch';

const url = 'https://example.test/rest/v1/orders';

it('retries a transient REST GET once and returns the later result', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response('ok'));
  expect((await createBoundedServiceFetch(fetcher, { delayMs: 1 })(url)).status).toBe(200);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([{ method: 'POST' }, { method: 'PATCH' }])('does not retry %j after an upstream failure', async init => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  expect((await createBoundedServiceFetch(fetcher, { delayMs: 1 })(url, init)).status).toBe(503);
  expect(fetcher).toHaveBeenCalledOnce();
});

it('leaves 429 Retry-After to the caller', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
  expect((await createBoundedServiceFetch(fetcher)(url)).status).toBe(429);
  expect(fetcher).toHaveBeenCalledOnce();
});

it('does not retry cancelled reads, including a Request with its own signal', async () => {
  const fetcher = vi.fn((_input, init) => new Promise<Response>((_, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }));
  const ctl = new AbortController();
  const pending = expect(createBoundedServiceFetch(fetcher)(new Request(url, { signal: ctl.signal }))).rejects.toMatchObject({ name: 'AbortError' });
  ctl.abort();
  await pending;
  expect(fetcher).toHaveBeenCalledOnce();
});

it('propagates a deadline for writes without replaying the action', async () => {
  const fetcher = vi.fn((_input, init) => new Promise<Response>((_, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }));
  await expect(createBoundedServiceFetch(fetcher, { writeMs: 5 })(url, { method: 'POST' })).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('supports older browsers without AbortSignal.timeout or any, without replaying auth POST', async () => {
  const originalTimeout = Object.getOwnPropertyDescriptor(AbortSignal,'timeout');
  const originalAny = Object.getOwnPropertyDescriptor(AbortSignal,'any');
  Object.defineProperty(AbortSignal,'timeout',{configurable:true,value:undefined});
  Object.defineProperty(AbortSignal,'any',{configurable:true,value:undefined});
  try {
    const caller = new AbortController();
    const auth = vi.fn().mockResolvedValue(new Response('ok'));
    const wrapped = createBoundedServiceFetch(auth, {writeMs:5});
    expect((await wrapped('https://example.test/auth/v1/token',{method:'POST',signal:caller.signal})).status).toBe(200);
    expect(auth).toHaveBeenCalledOnce();
    const stalled = vi.fn((_input, init) => new Promise<Response>((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
    }));
    await expect(createBoundedServiceFetch(stalled,{writeMs:5})(url,{method:'POST'})).rejects.toMatchObject({name:'TimeoutError'});
    expect(stalled).toHaveBeenCalledOnce();
  } finally {
    if(originalTimeout) Object.defineProperty(AbortSignal,'timeout',originalTimeout);
    else Reflect.deleteProperty(AbortSignal,'timeout');
    if(originalAny) Object.defineProperty(AbortSignal,'any',originalAny);
    else Reflect.deleteProperty(AbortSignal,'any');
  }
});
