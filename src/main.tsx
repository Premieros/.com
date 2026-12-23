import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary';
import { EntryLoading } from './components/EntryLoading';
import { registerOperationalTelemetry } from './lib/operationalTelemetry';
import { BUNKER_PUBLIC_ORIGIN } from './lib/publicOrigins';
import './index.css';
import './mobile-layer-fix.css';

const AiOAuthConsent = lazy(() => import('./features/ai/AiOAuthConsent').then(m => ({ default: m.AiOAuthConsent })));
const App = lazy(() => import('./app/App'));
const GuestEntryGate = lazy(() => import('./features/qr/GuestEntryGate').then(module => ({ default: module.GuestEntryGate })));
registerOperationalTelemetry();

if (typeof window !== 'undefined' && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL(`${import.meta.env.BASE_URL}sw.js`, document.baseURI)).catch((err) => {
      console.warn('[ServiceWorker] Registration failed:', err);
    });
  });
}

// BUNKER's printed branch QR opens its brand site. The order button uses
// ?bunker_order=1 to enter the existing QR ordering flow without redirecting back.
const isBunkerQr = window.location.hash.slice(5) === '3236a6be44494d89ba2b2a4e7c55fb140564f5a6ae5f4db7bcd7ace6eadeaf62' && window.location.hash.startsWith('#/qr/');
const redirectToBunker = isBunkerQr && new URLSearchParams(window.location.search).get('bunker_order') !== '1';
if (redirectToBunker) {
  window.location.replace(BUNKER_PUBLIC_ORIGIN);
} else {
  const hash = window.location.hash;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <Suspense fallback={<EntryLoading />}>
          {window.location.pathname === '/oauth/consent' ? <AiOAuthConsent /> : hash.startsWith('#/qr/')
            ? <GuestEntryGate key={hash.slice(5)} token={hash.slice(5)} />
            : <App />}
        </Suspense>
      </ErrorBoundary>
    </StrictMode>,
  );
}
