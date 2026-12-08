/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import { App } from './App';
import { FamilyJoinView } from './components/FamilyJoinView';
import { SharedDropView } from './components/SharedDropView';
import { SharedNoteView } from './components/SharedNoteView';
import { I18nProvider } from './i18n';
import { getRuntime, openExternalUrl } from './platform/bridge';

const rt = getRuntime();
if (rt === 'tauri' || rt === 'harmony') {
  document.addEventListener(
    'click',
    (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target !== '_blank') return;
      const href = anchor.href;
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        void openExternalUrl(href).catch(() => {});
      }
    },
    { capture: true },
  );
}

const shareMatch = window.location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)\/?$/);
const dropShareMatch = window.location.pathname.match(/^\/d\/([A-Za-z0-9_-]+)\/?$/);
const joinMatch = window.location.pathname.match(/^\/join\/([A-Za-z0-9_-]+)\/?$/);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      {shareMatch ? (
        <SharedNoteView token={shareMatch[1]} />
      ) : dropShareMatch ? (
        <SharedDropView token={dropShareMatch[1]} />
      ) : joinMatch ? (
        <FamilyJoinView code={joinMatch[1]} />
      ) : (
        <App />
      )}
    </I18nProvider>
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
