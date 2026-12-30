import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type KitchenBellMode = 'repeat' | 'once';

/** A clear kitchen bell. Respects browser audio gesture rules.
 * Repeat: POS/customer order alert until requests are handled.
 * Once: three distinct KDS rings for each newly detected batch of kitchen orders.
 */
export function useQrNotificationTone(count: number, enabled: boolean, mode: KitchenBellMode = 'repeat', scope = '') {
  const context = useRef<AudioContext | null>(null);
  const pending = useRef(count); pending.current = count;
  const lastPlayed = useRef(0);
  const bellScope = useRef(scope);
  const enabledNow = useRef(enabled); enabledNow.current = enabled;
  const nextKitchenStart = useRef(0);
  const kitchenVoices = useRef(new Set<{ oscillator: OscillatorNode; gain: GainNode }>());
  const previewing = useRef(false);
  const previewSequence = useRef(0);
  const cancelKitchenVoices = useCallback(() => {
    for (const { oscillator, gain } of kitchenVoices.current) {
      oscillator.onended = null;
      try { oscillator.stop(); } catch { /* Already ended. */ }
      oscillator.disconnect(); gain.disconnect();
    }
    kitchenVoices.current.clear();
    nextKitchenStart.current = 0;
  }, []);
  const [ready, setReady] = useState(false);
  const pulse = useCallback((preview = false) => {
    const audio = context.current;
    if (!audio || audio.state !== 'running' || (!preview && pending.current < 1)) return false;
    const kitchen = mode === 'once';
    // Leave a short silent gap between the three KDS rings so they stay
    // distinguishable in a noisy kitchen. Keep the POS alert unchanged.
    const frequencies = kitchen ? [1040, 1240, 1040] : [940, 1250];
    const spacing = kitchen ? 0.48 : 0.32;
    const decay = kitchen ? 0.32 : 0.55;
    const firstStart = kitchen ? Math.max(audio.currentTime, nextKitchenStart.current) : audio.currentTime;
    if (kitchen) nextKitchenStart.current = firstStart + 2 * spacing + decay + 0.12;
    frequencies.forEach((frequency, index) => {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      const start = firstStart + index * spacing;
      oscillator.type = 'triangle';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(kitchen ? 0.5 : 0.2, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + decay);
      oscillator.connect(gain); gain.connect(audio.destination);
      oscillator.start(start); oscillator.stop(start + decay + 0.01);
      const voice = { oscillator, gain };
      if (kitchen) kitchenVoices.current.add(voice);
      oscillator.onended = () => { kitchenVoices.current.delete(voice); oscillator.disconnect(); gain.disconnect(); };
    });
    return true;
  }, [mode]);
  const unlock = useCallback(async (enableFromGesture = false) => {
    if (!enabled && !(mode === 'once' && enableFromGesture)) return;
    try {
      if (!context.current) {
        const audio = new AudioContext();
        audio.onstatechange = () => setReady(audio.state === 'running');
        context.current = audio;
      }
      const audio = context.current;
      await audio.resume();
      if (context.current === audio && audio.state === 'running') setReady(true);
    } catch { setReady(false); }
  }, [enabled, mode]);
  useEffect(() => {
    if (!enabled) return;
    if (mode === 'once') void unlock();
    const activate = (event: Event) => {
      // A bell control has its own click handler; do not race a preview or
      // an explicit unmute through the global capture listener.
      if (mode === 'once' && event.target instanceof Element && event.target.closest('[data-kds-bell-control]')) return;
      if (context.current?.state !== 'running') void unlock();
    };
    window.addEventListener('pointerdown', activate);
    window.addEventListener('keydown', activate);
    // Touch pointerdown alone isn't a trusted activation for every browser.
    // A click/touchend/pointerup inside a deliberate gesture can resume WebKit.
    if (mode === 'once') {
      window.addEventListener('click', activate, true);
      window.addEventListener('touchend', activate, true);
      window.addEventListener('pointerup', activate, true);
    }
    return () => {
      window.removeEventListener('pointerdown', activate);
      window.removeEventListener('keydown', activate);
      if (mode === 'once') {
        window.removeEventListener('click', activate, true);
        window.removeEventListener('touchend', activate, true);
        window.removeEventListener('pointerup', activate, true);
      }
    };
  }, [enabled, mode, unlock]);
  useLayoutEffect(() => {
    if (mode !== 'once') return;
    if (bellScope.current !== scope || !enabled) {
      bellScope.current = scope;
      previewSequence.current++;
      previewing.current = false;
      lastPlayed.current = count;
      cancelKitchenVoices();
      return;
    }
    if (ready && !previewing.current && count > lastPlayed.current && pulse()) {
      lastPlayed.current = count;
    }
  }, [count, enabled, mode, pulse, ready, scope, cancelKitchenVoices]);
  useEffect(() => {
    if (mode !== 'repeat' || !enabled || !ready) return;
    if (count < 1) return;
    pulse();
    const timer = setInterval(pulse, 7000);
    return () => clearInterval(timer);
  }, [count, enabled, mode, pulse, ready]);
  useEffect(() => () => {
    const audio = context.current;
    context.current = null;
    if (audio) {
      cancelKitchenVoices();
      audio.onstatechange = null;
      void audio.close().catch(() => {});
    }
  }, [cancelKitchenVoices]);
  const preview = useCallback(async () => {
    if (!enabled) return false;
    if (mode !== 'once') {
      try { await unlock(); return pulse(true); } catch { return false; }
    }
    // A blocked resume promise may never settle. Every deliberate retry
    // gets a fresh attempt; older continuations must not emit another bell.
    const attempt = ++previewSequence.current;
    previewing.current = true;
    try {
      await unlock();
      if (attempt !== previewSequence.current || !enabledNow.current || bellScope.current !== scope) return false;
      cancelKitchenVoices();
      const played = pulse(true);
      // A deliberate audible preview also acknowledges any pending batch,
      // so the first activation cannot produce two overlapping alerts.
      if (played) lastPlayed.current = pending.current;
      return played;
    } catch { return false; }
    finally {
      if (attempt === previewSequence.current) {
        previewing.current = false;
        if (enabledNow.current && pending.current > lastPlayed.current && pulse()) {
          lastPlayed.current = pending.current;
        }
      }
    }
  }, [enabled, mode, unlock, pulse, cancelKitchenVoices, scope]);
  return { ready, unlock, preview };
}
