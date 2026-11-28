import '@testing-library/jest-dom/vitest';

const memoryStore = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => memoryStore.get(key) ?? null,
  setItem: (key: string, value: string) => { memoryStore.set(key, String(value)); },
  removeItem: (key: string) => { memoryStore.delete(key); },
  clear: () => { memoryStore.clear(); },
  get length() { return memoryStore.size; },
  key: (index: number) => Array.from(memoryStore.keys())[index] ?? null,
};

try {
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageMock,
    configurable: true,
    writable: true,
  });
} catch {
  // Ignored in non-DOM environments
}

if (typeof window !== 'undefined') {
  try {
    Object.defineProperty(window, 'localStorage', {
      value: localStorageMock,
      configurable: true,
      writable: true,
    });
  } catch {
    // Ignored in non-DOM environments
  }
}

