import { Plus, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';

/** Open-notebook tabs above the editor. Hidden while only one notebook is open. */
export function NotebookTabs() {
  const openTabIds = useAppStore((s) => s.openTabIds);
  const notebooks = useAppStore((s) => s.notebooks);
  const activeNotebookId = useAppStore((s) => s.activeNotebookId);
  const openNotebook = useAppStore((s) => s.openNotebook);
  const closeNotebookTab = useAppStore((s) => s.closeNotebookTab);
  const closeEditor = useAppStore((s) => s.closeEditor);

  // Safety net: notebooks trashed or removed elsewhere (e.g. by sync) never show as tabs
  const tabs = openTabIds
    .map((id) => notebooks.find((n) => n.id === id && !n.trashedAt))
    .filter((n): n is NonNullable<typeof n> => Boolean(n));

  if (tabs.length < 2) return null;

  return (
    <nav className="notebook-tabs" aria-label="열린 노트">
      <div className="notebook-tabs-scroll" role="tablist">
        {tabs.map((nb) => {
          const active = nb.id === activeNotebookId;
          return (
            <div
              key={nb.id}
              className={`notebook-tab ${active ? 'is-active' : ''}`}
              data-notebook-id={nb.id}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="notebook-tab-main"
                title={nb.title}
                onClick={() => {
                  if (!active) void openNotebook(nb.id);
                }}
              >
                <span className="notebook-tab-dot" style={{ background: nb.coverColor }} />
                <span className="notebook-tab-title">{nb.title}</span>
              </button>
              <button
                type="button"
                className="notebook-tab-close"
                aria-label={`${nb.title} 탭 닫기`}
                title="탭 닫기"
                onClick={() => void closeNotebookTab(nb.id)}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        id="btn-tab-open-library"
        className="notebook-tab-add"
        title="다른 노트 열기 (서재로)"
        aria-label="다른 노트 열기"
        onClick={() => closeEditor()}
      >
        <Plus size={14} />
      </button>
    </nav>
  );
}
