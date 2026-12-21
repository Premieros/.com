import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/context/LanguageContext';
import { ToastProvider } from '@/components/Toast';
import { LoginSurface } from '@/features/auth/pages/LoginSurface';
import '../index.css';
import '../mobile-layer-fix.css';

// Deliberately independent of the application bootstrap: no Supabase client,
// auth session, service worker, telemetry, cloud fallback or print lifecycle.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MemoryRouter>
      <LanguageProvider>
        <ToastProvider>
          <LoginSurface previewOnly />
        </ToastProvider>
      </LanguageProvider>
    </MemoryRouter>
  </StrictMode>,
);
