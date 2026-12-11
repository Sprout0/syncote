import { useEffect } from 'react';
import { SettingsModal } from './components/common/SettingsModal.tsx';
import { EditorView } from './components/editor/EditorView.tsx';
import { LibraryView } from './components/library/LibraryView.tsx';
import { useAppStore } from './store/useAppStore.ts';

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
