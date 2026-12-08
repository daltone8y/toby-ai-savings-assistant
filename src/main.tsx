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
