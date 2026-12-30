import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './assets/fonts/pretendard/pretendard.css';
import './styles/tokens.css';
import './styles/layout.css';
import './styles/library.css';
import './styles/editor.css';
import App from './App.tsx';
import { IS_BETA } from './utils/appChannel.ts';

if (IS_BETA) {
  document.title = `[베타] ${document.title}`;
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swRefreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || swRefreshing) return;
    swRefreshing = true;
    window.location.reload();
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
