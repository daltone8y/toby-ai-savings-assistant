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

// Register the offline shell only in production. The worker deliberately skips
// runtime configuration and all API/auth/payment endpoints.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Install support is optional; a registration failure must not block Toby.
    });
  });
}
