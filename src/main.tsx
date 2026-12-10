import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { TobyAccessGate } from './components/TobyAccessGate.tsx';
import LegalPage from './components/LegalPage.tsx';
import './index.css';

// Keep install/offline support limited to production builds.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // The app remains usable if service-worker registration is unavailable.
    });
  });
}

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const legalKind = path === '/privacy' ? 'privacy' : path === '/terms' ? 'terms' : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {legalKind ? <LegalPage kind={legalKind} /> : <TobyAccessGate><App /></TobyAccessGate>}
  </StrictMode>
);
