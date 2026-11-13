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
