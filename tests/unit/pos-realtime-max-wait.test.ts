import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  channels: new Map<string, {
    handlers: Map<string, (payload: unknown) => void>;
    subscribed?: (status: string) => void;
  }>(),
  removeChannel: vi.fn(),
}));

vi.mock('@/api', () => ({
  supabase: {
    channel: (name: string) => {
      const state: { handlers: Map<string, (payload: unknown) => void>; subscribed?: (status: string) => void } = {
        handlers: new Map(),
      };
      mocked.channels.set(name, state);
      const channel = {
        on: (_event: string, config: { table: string }, callback: (payload: unknown) => void) => {
          state.handlers.set(config.table, callback);
          return channel;
        },
        subscribe: (callback: (status: string) => void) => {
          state.subscribed = callback;
          return channel;
        },
      };
      return channel;
    },
    removeChannel: mocked.removeChannel,
  },
}));

import { subscribePosRealtime } from '@/features/pos/services/posRealtime';

const cleanups: (() => void)[] = [];
function listen(options: Parameters<typeof subscribePosRealtime>[0]) {
  const retire = subscribePosRealtime(options);
  const cleanup = () => {
    const index = cleanups.indexOf(cleanup);
    if (index < 0) return;
    cleanups.splice(index, 1);
    retire();
  };
  cleanups.push(cleanup);
  return cleanup;
}
const channelFor = (branchId: string) => mocked.channels.get(`pos-realtime-${branchId}`)!;
function emit(branchId: string, table = 'orders') {
  channelFor(branchId).handlers.get(table)!({ eventType: 'UPDATE', new: { id: 'synthetic' } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
  mocked.channels.clear();
  mocked.removeChannel.mockClear();
});
afterEach(() => {
  for (const cleanup of [...cleanups]) cleanup();
  vi.useRealTimers();
});

describe('bounded POS realtime event coalescing', () => {
  it('refreshes at most once per sustained one-second window and flushes the final quiet burst', () => {
    const refresh = vi.fn();
    listen({ branchId: 'a', onEvent: refresh, debounceMs: 100 });
    for (let i = 0; i < 50; i++) {
      emit('a');
      vi.advanceTimersByTime(50);
      if (i === 19) expect(refresh).toHaveBeenCalledTimes(1);
      if (i === 39) expect(refresh).toHaveBeenCalledTimes(2);
    }
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(100);
    expect(refresh).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(30_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('keeps quiet-period debounce and event filtering across shared listeners', () => {
    const all = vi.fn(), watched = vi.fn();
    listen({ branchId: 'a', onEvent: all, debounceMs: 100 });
    listen({ branchId: 'a', onEvent: watched, shouldRefresh: e => e.table === 'order_kitchen_sends' });
    emit('a'); vi.advanceTimersByTime(50); emit('a', 'order_kitchen_sends');
    vi.advanceTimersByTime(99);
    expect(all).not.toHaveBeenCalled(); expect(watched).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(all).toHaveBeenCalledOnce(); expect(watched).toHaveBeenCalledOnce();
    emit('a'); vi.advanceTimersByTime(100);
    expect(all).toHaveBeenCalledTimes(2); expect(watched).toHaveBeenCalledOnce();
  });

  it('retires queued listeners on branch switch, ignores old channel events and leaves no idle timer', () => {
    const old = vi.fn(), current = vi.fn(), remaining = vi.fn();
    const retireOld = listen({ branchId: 'a', onEvent: old, debounceMs: 100 });
    const retireRemaining = listen({ branchId: 'a', onEvent: remaining, shouldRefresh: e => e.table === 'order_items' });
    const previous = channelFor('a');
    emit('a'); retireOld();
    vi.advanceTimersByTime(1_000);
    expect(old).not.toHaveBeenCalled(); expect(remaining).not.toHaveBeenCalled();
    retireRemaining();
    listen({ branchId: 'b', onEvent: current, debounceMs: 100 });
    previous.handlers.get('orders')!({ eventType: 'UPDATE' });
    previous.subscribed?.('SUBSCRIBED');
    emit('b');
    vi.advanceTimersByTime(100);
    expect(current).toHaveBeenCalledOnce(); expect(old).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(current).toHaveBeenCalledOnce();
    expect(mocked.removeChannel).toHaveBeenCalledOnce();
  });

  it('reconnect shares the same pending window rather than restarting its deadline', () => {
    const refresh = vi.fn();
    listen({ branchId: 'a', onEvent: refresh, debounceMs: 100 });
    for (let i=0; i<20; i++) {
      emit('a'); channelFor('a').subscribed?.('SUBSCRIBED');
      vi.advanceTimersByTime(50);
    }
    expect(refresh).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000);
    expect(refresh).toHaveBeenCalledOnce();
  });
});
