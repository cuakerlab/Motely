/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import { App } from './App';
import { SharedNoteView } from './components/SharedNoteView';

const shareMatch = window.location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)\/?$/);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {shareMatch ? <SharedNoteView token={shareMatch[1]} /> : <App />}
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
