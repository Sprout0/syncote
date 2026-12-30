import { Suspense, lazy, useEffect } from 'react';
import { LibraryView } from './components/library/LibraryView.tsx';
import { flushPendingPageSaves, useAppStore } from './store/useAppStore.ts';
import { ensurePersistentStorage } from './utils/storagePersistence.ts';
import { SESSION_STORAGE_KEY } from './sync/googleAuth.ts';
import { IS_BETA } from './utils/appChannel.ts';
import { onOtherTabChange } from './utils/otherTabs.ts';
import { SaveProblemBanner } from './components/common/SaveProblemBanner.tsx';
import { NotebookTabs } from './components/editor/NotebookTabs.tsx';

// Code splitting: the editor (pdf.js, ink engine, toolbars) and settings load on first use
const EditorView = lazy(() =>
  import('./components/editor/EditorView.tsx').then((m) => ({ default: m.EditorView })),
);
const SettingsModal = lazy(() =>
  import('./components/common/SettingsModal.tsx').then((m) => ({ default: m.SettingsModal })),
);

function ChunkFallback() {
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
      불러오는 중...
    </div>
  );
}

export default function App() {
  const {
    initialized,
    notebooks,
    activeNotebookId,
    settingsOpen,
    toastMessage,
    toastAction,
    initApp,
    openQuickMemo,
    clearToast,
  } = useAppStore();

  useEffect(() => {
    void initApp();
  }, [initApp]);

  // 빠른 메모 from the app icon's long-press menu (manifest shortcut)
  useEffect(() => {
    if (!initialized) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('quick-memo')) return;
    url.searchParams.delete('quick-memo');
    window.history.replaceState(window.history.state, '', url);
    void openQuickMemo();
  }, [initialized, openQuickMemo]);

  // Local-first data protection: ask the browser not to evict IndexedDB (notes, PDFs, images)
  useEffect(() => ensurePersistentStorage(), []);

  useEffect(() => {
    const onOnlineStatus = () => {
      useAppStore.getState().handleOnlineStatusChange();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        // On a tablet this is often the last thing an app hears before it is stopped
        void flushPendingPageSaves();
        return;
      }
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
    // Only fires for changes made in another tab; key null: everything was cleared
    const onStorage = (e: StorageEvent) => {
      if (e.key === SESSION_STORAGE_KEY || e.key === null) {
        useAppStore.getState().handleGoogleSessionChange();
      }
    };
    const onPageHide = () => {
      void flushPendingPageSaves();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      onPageHide();
      // The browser asks before it closes a page with writing that could not be saved
      if (useAppStore.getState().saveProblem) e.preventDefault();
    };
    const stopListening = onOtherTabChange((change) => {
      void useAppStore.getState().applyOtherTabChange(change);
    });

    window.addEventListener('online', onOnlineStatus);
    window.addEventListener('offline', onOnlineStatus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('storage', onStorage);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('online', onOnlineStatus);
      window.removeEventListener('offline', onOnlineStatus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      stopListening();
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
        <div className="editor-frame">
          <NotebookTabs />
          <div className="editor-frame-body">
            <Suspense fallback={<ChunkFallback />}>
              <EditorView key={activeNotebook.id} notebook={activeNotebook} />
            </Suspense>
          </div>
        </div>
      ) : (
        <LibraryView />
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      )}

      {IS_BETA && (
        <div className="beta-channel-badge" title="테스트용 베타 버전: 노트와 Drive 폴더(Syncote-beta)가 정식 버전과 분리되어 있습니다">
          BETA
        </div>
      )}

      <SaveProblemBanner />

      {toastMessage && (
        <div
          className="toast-banner"
          role="status"
        >
          <span>{toastMessage}</span>
          {toastAction && (
            <button
              type="button"
              id="btn-toast-action"
              className="toast-action"
              onClick={(e) => {
                e.stopPropagation();
                toastAction.run();
                clearToast();
              }}
            >
              {toastAction.label}
            </button>
          )}
        </div>
      )}
    </>
  );
}
