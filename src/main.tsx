import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './assets/fonts/pretendard/pretendard.css';
import './styles/tokens.css';
import './styles/layout.css';
import './styles/library.css';
import './styles/editor.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx';
import { useAppStore } from './store/useAppStore.ts';
import { startAppUpdates } from './utils/appUpdate.ts';
import { reloadApp } from './utils/reloadApp.ts';
import { IS_BETA } from './utils/appChannel.ts';

if (IS_BETA) {
  document.title = `[베타] ${document.title}`;
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const base = import.meta.env.BASE_URL;
  startAppUpdates(navigator.serviceWorker, `${base}sw.js`, base, {
    onReady: (applyUpdate) => useAppStore.setState({ applyUpdate }),
    canRestartNow: () => {
      const { activeNotebookId, settingsOpen } = useAppStore.getState();
      return performance.now() < 4000 && !activeNotebookId && !settingsOpen && !document.querySelector('[role="dialog"]');
    },
    reload: () => void reloadApp(),
  }).catch(() => undefined); // The app works without it, only not offline
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
