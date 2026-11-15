import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { TobyAccessGate } from './components/TobyAccessGate.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TobyAccessGate><App /></TobyAccessGate>
  </StrictMode>
);

// PWA install support: register the service worker in production builds only,
// so the Vite dev server keeps serving fresh modules. Best effort — the app
// works exactly as before if registration is unsupported or fails.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* no install prompt; app behaviour is unchanged */
    });
  });
}
