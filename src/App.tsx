import { useEffect } from 'react';
import { SettingsModal } from './components/common/SettingsModal.tsx';
import { EditorView } from './components/editor/EditorView.tsx';
import { LibraryView } from './components/library/LibraryView.tsx';
import { flushPendingPageSaves, useAppStore } from './store/useAppStore.ts';
import { ensurePersistentStorage } from './utils/storagePersistence.ts';

export default function App() {
  const {
    initialized,
    notebooks,
    activeNotebookId,
    settingsOpen,
    toastMessage,
    initApp,
    clearToast,
  } = useAppStore();

  useEffect(() => {
    void initApp();
  }, [initApp]);

  // Local-first data protection: ask the browser not to evict IndexedDB (notes, PDFs, images)
  useEffect(() => ensurePersistentStorage(), []);

  useEffect(() => {
    const onOnlineStatus = () => {
      useAppStore.getState().handleOnlineStatusChange();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const st = useAppStore.getState();
      if (
        !st.googleConnected ||
        st.googleSessionExpired ||
        !st.settings.autoSyncEnabled ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        return;
      }
      const elapsed = st.lastSyncedAt ? Date.now() - st.lastSyncedAt : Infinity;
      if (elapsed >= 15_000) {
        void st.syncNow({ silent: true });
      }
    };
    const onPageHide = () => {
      void flushPendingPageSaves();
    };

    window.addEventListener('online', onOnlineStatus);
    window.addEventListener('offline', onOnlineStatus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      window.removeEventListener('online', onOnlineStatus);
      window.removeEventListener('offline', onOnlineStatus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
    };
  }, []);

  const activeNotebook = activeNotebookId
    ? notebooks.find((n) => n.id === activeNotebookId) ?? null
    : null;

  if (!initialized) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-secondary)',
          fontSize: 14,
        }}
      >
        Syncote 불러오는 중...
      </div>
    );
  }

  return (
    <>
      {activeNotebook ? (
        <EditorView key={activeNotebook.id} notebook={activeNotebook} />
      ) : (
        <LibraryView />
      )}

      {settingsOpen && <SettingsModal />}

      {toastMessage && (
        <div
          className="toast-banner"
          role="status"
          onClick={() => clearToast()}
          title="클릭하여 닫기"
        >
          <span>{toastMessage}</span>
        </div>
      )}
    </>
  );
}
