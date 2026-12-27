import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type KitchenBellMode = 'repeat' | 'once';

/** A clear kitchen bell. Respects browser audio gesture rules.
 * Repeat: POS/customer order alert until requests are handled.
 * Once: three distinct KDS rings for each newly detected batch of kitchen orders.
 */
export function useQrNotificationTone(count: number, enabled: boolean, mode: KitchenBellMode = 'repeat') {
  const context = useRef<AudioContext | null>(null);
  const pending = useRef(count); pending.current = count;
  const lastPlayed = useRef(0);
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
    const firstStart = audio.currentTime;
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
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    });
    return true;
  }, [mode]);
  const unlock = useCallback(async () => {
    if (!enabled) return;
    try {
      if (!context.current) {
        const audio = new AudioContext();
        audio.onstatechange = () => setReady(audio.state === 'running');
        context.current = audio;
      }
      await context.current.resume();
      if (context.current.state === 'running') setReady(true);
    } catch { setReady(false); }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    if (mode === 'once') void unlock();
    const activate = () => { if (context.current?.state !== 'running') void unlock(); };
    window.addEventListener('pointerdown', activate);
    window.addEventListener('keydown', activate);
    return () => {
      window.removeEventListener('pointerdown', activate);
      window.removeEventListener('keydown', activate);
    };
  }, [enabled, mode, unlock]);
  useLayoutEffect(() => {
    if (mode === 'once' && enabled && ready && count > lastPlayed.current && pulse()) {
      lastPlayed.current = count;
    }
  }, [count, enabled, mode, pulse, ready]);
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
      audio.onstatechange = null;
      void audio.close().catch(() => {});
    }
  }, []);
  const preview = useCallback(async () => {
    if (!enabled) return false;
    try {
      await unlock();
      return pulse(true);
    } catch { return false; }
  }, [enabled, unlock, pulse]);
  return { ready, unlock, preview };
}
