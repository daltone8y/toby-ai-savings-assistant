import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { TobyAccessGate } from './components/TobyAccessGate.tsx';
import LegalPage from './components/LegalPage.tsx';
import './index.css';

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const legalKind = path === '/privacy' ? 'privacy' : path === '/terms' ? 'terms' : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {legalKind ? <LegalPage kind={legalKind} /> : <TobyAccessGate><App /></TobyAccessGate>}
  </StrictMode>
);


// Register Toby's production-only offline shell. Runtime config, account data,
// APIs, and payment endpoints are intentionally excluded from the cache.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // PWA support is optional; registration failure must never block Toby.
    });
  });
}
