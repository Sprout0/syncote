import { Suspense, lazy, useEffect, useState } from 'react';
import { LibraryView } from './components/library/LibraryView.tsx';
import { flushPendingPageSaves, useAppStore } from './store/useAppStore.ts';
import { ensurePersistentStorage } from './utils/storagePersistence.ts';
import { SESSION_STORAGE_KEY } from './sync/googleAuth.ts';
import { IS_BETA } from './utils/appChannel.ts';
import { onOtherTabChange } from './utils/otherTabs.ts';
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx';
import { UpdateBanner } from './components/common/UpdateBanner.tsx';
import { reloadApp, takeRememberedNotebook } from './utils/reloadApp.ts';
import { SaveProblemBanner } from './components/common/SaveProblemBanner.tsx';
import { AskDialog } from './components/common/AskDialog.tsx';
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

const SLOW_START_MS = 10_000;

/** While the notebooks are being read, and when that did not work */
function StartScreen() {
  const loadFailed = useAppStore((s) => s.loadFailed);
  const initApp = useAppStore((s) => s.initApp);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!loadFailed && !slow) {
    return <div className="trouble-screen">Syncote 불러오는 중...</div>;
  }
  return (
    <div className="trouble-screen" role="alert">
      <h2>{loadFailed ? '노트를 읽지 못했습니다' : '여는 데 오래 걸리고 있습니다'}</h2>
      <p>
        {loadFailed
          ? '이 기기에 저장된 노트를 지금 읽을 수 없습니다. 노트가 지워졌다는 뜻은 아닙니다. 계속되면 다른 탭을 닫거나 기기를 다시 시작해 보세요.'
          : 'Syncote를 연 다른 탭이 있으면 닫고 앱을 다시 시작해 보세요.'}
      </p>
      <div className="trouble-actions">
        {loadFailed && (
          <button type="button" id="btn-retry-load" className="btn btn-primary" onClick={() => void initApp()}>
            다시 시도
          </button>
        )}
        <button
          type="button"
          id="btn-restart-app"
          className={loadFailed ? 'btn' : 'btn btn-primary'}
          onClick={() => void reloadApp()}
        >
          앱 다시 시작
        </button>
      </div>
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
    closeEditor,
    setSettingsOpen,
  } = useAppStore();

  useEffect(() => {
    void initApp();
  }, [initApp]);

  // Started again on purpose (new version, missing file): back to where the user was
  useEffect(() => {
    if (!initialized) return;
    const id = takeRememberedNotebook();
    if (id) void useAppStore.getState().openNotebook(id);
  }, [initialized]);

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

  if (!initialized) return <StartScreen />;

  return (
    <>
      {activeNotebook ? (
        <div className="editor-frame">
          <NotebookTabs />
          <div className="editor-frame-body">
            <ErrorBoundary key={activeNotebook.id} onLeave={() => closeEditor()}>
              <Suspense fallback={<ChunkFallback />}>
                <EditorView key={activeNotebook.id} notebook={activeNotebook} />
              </Suspense>
            </ErrorBoundary>
          </div>
        </div>
      ) : (
        <LibraryView />
      )}

      {settingsOpen && (
        <ErrorBoundary leaveLabel="닫기" onLeave={() => setSettingsOpen(false)}>
          <Suspense fallback={null}>
            <SettingsModal />
          </Suspense>
        </ErrorBoundary>
      )}

      {IS_BETA && (
        <div className="beta-channel-badge" title="테스트용 베타 버전: 노트와 Drive 폴더(Syncote-beta)가 정식 버전과 분리되어 있습니다">
          BETA
        </div>
      )}

      <AskDialog />
      <SaveProblemBanner />
      <UpdateBanner />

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
