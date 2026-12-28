import { Suspense, lazy, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  Cloud,
  CloudOff,
  FileUp,
  FolderPlus,
  Menu,
  Moon,
  NotebookPen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { getTodayDateKey } from '../../utils/pageOps.ts';
import { LIBRARY_SORT_LABELS, sortNotebooks } from '../../utils/librarySort.ts';
import type { LibrarySort } from '../../types/schema.ts';
import { NewNotebookModal } from './NewNotebookModal.tsx';
import { SampleDiaryModal } from './SampleDiaryModal.tsx';
import { NotebookCard } from './NotebookCard.tsx';
import { FOLDER_COLORS } from '../../db/defaults.ts';
import { FolderGlyph } from './FolderGlyph.tsx';

const LibraryCalendarModal = lazy(() =>
  import('./LibraryCalendarModal.tsx').then((m) => ({ default: m.LibraryCalendarModal })),
);

export function LibraryView() {
  const {
    folders,
    notebooks,
    selectedFolderId,
    libraryFilter,
    selectedTag,
    searchQuery,
    loading,
    settings,
    googleConnected,
    googleSessionExpired,
    syncStatus,
    pendingSyncCount,
    setSelectedFolderId,
    setLibraryFilter,
    setSelectedTag,
    setSearchQuery,
    addFolder,
    editFolderName,
    setFolderColor,
    removeFolder,
    createNewNotebook,
    importPdfFile,
    createAndOpenSampleDiary,
    openNotebook,
    openTodayDiaryPage,
    openQuickMemo,
    setLibrarySort,
    renameNotebook,
    duplicateNotebook,
    moveNotebookToFolder,
    toggleNotebookFavorite,
    pinPrimaryDiary,
    updateNotebookTags,
    trashNotebook,
    restoreNotebook,
    permanentlyDeleteNotebook,
    emptyTrash,
    setThemeMode,
    setSettingsOpen,
    syncNow,
  } = useAppStore();

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [sampleDiaryOpen, setSampleDiaryOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const activeNotebooks = useMemo(
    () => notebooks.filter((n) => !n.trashedAt),
    [notebooks],
  );

  const trashedNotebooks = useMemo(
    () =>
      notebooks
        .filter((n) => Boolean(n.trashedAt))
        .sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0)),
    [notebooks],
  );

  const primaryDiary = useMemo(
    () => activeNotebooks.find((n) => n.isPrimaryDiary) ?? null,
    [activeNotebooks],
  );

  const allTags = useMemo(() => {
    const tagSet = new Set<string>();
    activeNotebooks.forEach((nb) => nb.tags.forEach((t) => tagSet.add(t)));
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b, 'ko'));
  }, [activeNotebooks]);

  const filteredNotebooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (libraryFilter === 'trash') {
      return trashedNotebooks.filter((nb) => {
        if (!q) return true;
        return (
          nb.title.toLowerCase().includes(q) ||
          nb.tags.some((t) => t.toLowerCase().includes(q))
        );
      });
    }
    const shown = activeNotebooks.filter((nb) => {
      if (libraryFilter === 'favorites' && !nb.favorite) return false;
      if (selectedFolderId !== null && nb.folderId !== selectedFolderId) return false;
      if (selectedTag && !nb.tags.includes(selectedTag)) return false;
      if (q) {
        const matchTitle = nb.title.toLowerCase().includes(q);
        const matchTag = nb.tags.some((t) => t.toLowerCase().includes(q));
        if (!matchTitle && !matchTag) return false;
      }
      return true;
    });
    return sortNotebooks(shown, settings.librarySort);
  }, [
    activeNotebooks,
    trashedNotebooks,
    libraryFilter,
    selectedFolderId,
    selectedTag,
    searchQuery,
    settings.librarySort,
  ]);

  const activeFolderTitle = useMemo(() => {
    if (libraryFilter === 'trash') return '휴지통';
    if (selectedTag) return `#${selectedTag}`;
    if (libraryFilter === 'favorites') return '즐겨찾기';
    if (selectedFolderId) {
      return folders.find((f) => f.id === selectedFolderId)?.name ?? '폴더';
    }
    return '전체 노트북';
  }, [selectedTag, libraryFilter, selectedFolderId, folders]);

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    await addFolder(name);
    setNewFolderName('');
    setAddingFolder(false);
  };

  const handleRenameFolder = () => {
    if (!renamingFolder) return;
    setRenamingFolder(null);
    void editFolderName(renamingFolder.id, renamingFolder.name);
  };

  const handleLibraryDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))) {
      void importPdfFile(file, selectedFolderId);
    }
  };

  const todayDisplay = getTodayDateKey();
  const isDark =
    settings.themeMode === 'dark' ||
    (settings.themeMode === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  return (
    <div
      className="library-shell"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleLibraryDrop}
    >
      {sidebarOpen && (
        <div
          className="sidebar-mobile-backdrop"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <aside className={`library-sidebar ${sidebarOpen ? 'is-open' : ''}`}>
        <div className="library-brand">
          <div className="library-brand-title">
            <img src="./icon.svg" alt="" className="library-brand-logo" />
            <h1>Syncote</h1>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            aria-label="설정 열기"
            title="설정"
          >
            <Settings size={17} />
          </button>
        </div>

        {/* Today's Diary One-Tap Card */}
        <div className="today-diary-card">
          <div className="today-diary-card-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Calendar size={14} /> 오늘의 다이어리
            </span>
            <span>{todayDisplay}</span>
          </div>

          {primaryDiary ? (
            <>
              <div className="today-diary-card-title">{primaryDiary.title}</div>
              <button
                type="button"
                id="btn-today-diary"
                className="btn btn-primary"
                onClick={() => {
                  setSidebarOpen(false);
                  void openTodayDiaryPage();
                }}
              >
                오늘 페이지 바로 열기
              </button>
            </>
          ) : (
            <>
              <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                대표 다이어리를 지정하면 오늘 날짜 페이지로 바로 진입할 수 있습니다.
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSidebarOpen(false);
                  setSampleDiaryOpen(true);
                }}
              >
                <Sparkles size={14} /> 2027 기본 다이어리로 시작
              </button>
            </>
          )}
        </div>

        {/* Core Filters */}
        <nav className="sidebar-section" aria-label="기본 보기">
          <button
            type="button"
            className={`sidebar-nav-item ${
              libraryFilter === 'all' && selectedFolderId === null && selectedTag === null
                ? 'is-active'
                : ''
            }`}
            onClick={() => {
              setLibraryFilter('all');
              setSelectedFolderId(null);
              setSelectedTag(null);
              setSidebarOpen(false);
            }}
          >
            <span className="sidebar-nav-left">
              <BookOpen size={15} />
              <span className="sidebar-nav-label">전체 노트</span>
            </span>
            <span className="sidebar-nav-count">{activeNotebooks.length}</span>
          </button>

          <button
            type="button"
            className={`sidebar-nav-item ${libraryFilter === 'favorites' ? 'is-active' : ''}`}
            onClick={() => {
              setLibraryFilter('favorites');
              setSelectedFolderId(null);
              setSelectedTag(null);
              setSidebarOpen(false);
            }}
          >
            <span className="sidebar-nav-left">
              <Star size={15} />
              <span className="sidebar-nav-label">즐겨찾기</span>
            </span>
            <span className="sidebar-nav-count">
              {activeNotebooks.filter((n) => n.favorite).length}
            </span>
          </button>

          <button
            type="button"
            id="btn-nav-trash"
            className={`sidebar-nav-item ${libraryFilter === 'trash' ? 'is-active' : ''}`}
            onClick={() => {
              setLibraryFilter('trash');
              setSelectedFolderId(null);
              setSelectedTag(null);
              setSidebarOpen(false);
            }}
          >
            <span className="sidebar-nav-left">
              <Trash2 size={15} />
              <span className="sidebar-nav-label">휴지통</span>
            </span>
            <span className="sidebar-nav-count">{trashedNotebooks.length}</span>
          </button>
        </nav>

        {/* Folders */}
        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <span>폴더</span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => setAddingFolder((v) => !v)}
              aria-label="새 폴더 추가"
              title="새 폴더"
            >
              <FolderPlus size={14} />
            </button>
          </div>

          {addingFolder && (
            <div style={{ display: 'flex', gap: '6px', padding: '4px 6px' }}>
              <input
                className="text-input"
                style={{ height: 32, fontSize: 13 }}
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="폴더 이름"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateFolder();
                }}
                autoFocus
              />
              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 32, padding: '0 10px', fontSize: 12 }}
                onClick={() => void handleCreateFolder()}
              >
                추가
              </button>
            </div>
          )}

          {folders.map((fld) => {
            const count = activeNotebooks.filter((n) => n.folderId === fld.id).length;
            const isActive = libraryFilter !== 'trash' && selectedFolderId === fld.id;
            if (renamingFolder?.id === fld.id) {
              return (
                <div key={fld.id} className="folder-editor">
                  <input
                    className="text-input folder-rename-input"
                    value={renamingFolder.name}
                    aria-label="폴더 이름"
                    autoFocus
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => setRenamingFolder({ id: fld.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return; // Hangul still being typed
                      if (e.key === 'Enter') handleRenameFolder();
                      if (e.key === 'Escape') setRenamingFolder(null);
                    }}
                    onBlur={handleRenameFolder}
                  />
                  {/* Pressing a colour must not blur the name, which would close the editor */}
                  <div
                    className="folder-color-row"
                    role="group"
                    aria-label="폴더 색"
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    {[{ name: '기본', hex: null }, ...FOLDER_COLORS].map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        className={`folder-color-btn ${(fld.color ?? null) === c.hex ? 'is-active' : ''}`}
                        style={{ color: c.hex ?? 'var(--text-secondary)' }}
                        aria-label={`폴더 색 ${c.name}`}
                        aria-pressed={(fld.color ?? null) === c.hex}
                        title={c.name}
                        onClick={() => void setFolderColor(fld.id, c.hex)}
                      >
                        <FolderGlyph color={c.hex ?? undefined} />
                      </button>
                    ))}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={fld.id}
                style={{ display: 'flex', alignItems: 'center', gap: '2px' }}
              >
                <button
                  type="button"
                  className={`sidebar-nav-item ${isActive ? 'is-active' : ''}`}
                  onClick={() => {
                    setLibraryFilter('all');
                    setSelectedTag(null);
                    setSelectedFolderId(fld.id);
                    setSidebarOpen(false);
                  }}
                >
                  <span className="sidebar-nav-left">
                    <FolderGlyph color={fld.color} />
                    <span className="sidebar-nav-label">{fld.name}</span>
                  </span>
                  <span className="sidebar-nav-count">{count}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 26, height: 26 }}
                  onClick={() => setRenamingFolder({ id: fld.id, name: fld.name })}
                  aria-label={`${fld.name} 폴더 이름·색 변경`}
                  title="이름·색 변경"
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 26, height: 26 }}
                  onClick={() => {
                    if (window.confirm(`"${fld.name}" 폴더를 삭제할까요?`)) {
                      void removeFolder(fld.id);
                    }
                  }}
                  aria-label={`${fld.name} 폴더 삭제`}
                  title="폴더 삭제"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })}
        </div>

        {/* Tags */}
        {allTags.length > 0 && (
          <div className="sidebar-section">
            <div className="sidebar-section-header">
              <span>태그</span>
            </div>
            <div className="tag-cloud">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`tag-chip ${selectedTag === tag ? 'is-active' : ''}`}
                  onClick={() => {
                    setLibraryFilter('all');
                    setSelectedFolderId(null);
                    setSelectedTag(selectedTag === tag ? null : tag);
                    setSidebarOpen(false);
                  }}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>

      <main className="library-main">
        <header className="library-topbar">
          <div className="library-search-wrap">
            <button
              type="button"
              className="icon-btn mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="사이드바 열기"
            >
              <Menu size={18} />
            </button>

            <div className="library-search-box">
              <Search size={15} className="library-search-icon" />
              <input
                id="input-library-search"
                className="library-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="노트 제목 또는 태그 검색..."
              />
            </div>
          </div>

          <div className="library-actions">
            <input
              ref={pdfInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void importPdfFile(file, selectedFolderId);
                  e.target.value = '';
                }
              }}
            />

            <button
              type="button"
              id="btn-sample-diary"
              className="btn"
              disabled={loading}
              onClick={() => setSampleDiaryOpen(true)}
            >
              <Sparkles size={15} /> 2027 기본 다이어리
            </button>

            <button
              type="button"
              id="btn-import-pdf"
              className="btn"
              disabled={loading}
              onClick={() => pdfInputRef.current?.click()}
            >
              <FileUp size={15} /> PDF 불러오기
            </button>

            <button
              type="button"
              id="btn-quick-memo"
              className="btn"
              disabled={loading}
              onClick={() => void openQuickMemo()}
              title="'빠른 메모' 노트에 새 페이지를 추가하고 바로 엽니다"
            >
              <NotebookPen size={15} /> 빠른 메모
            </button>

            <button
              type="button"
              id="btn-new-notebook"
              className="btn btn-primary"
              disabled={loading}
              onClick={() => setNewModalOpen(true)}
            >
              <Plus size={15} /> 새 노트북
            </button>

            <button
              type="button"
              id="btn-library-calendar"
              className="btn"
              onClick={() => setCalendarOpen(true)}
              title="월간 캘린더 (일정 · 날짜별 다이어리 페이지)"
            >
              <Calendar size={15} /> 캘린더
            </button>

            <button
              type="button"
              id="btn-library-sync"
              className={`btn sync-pill ${
                syncStatus === 'syncing'
                  ? 'is-syncing'
                  : syncStatus === 'offline'
                    ? 'is-offline'
                    : googleSessionExpired || syncStatus === 'error'
                      ? 'is-error'
                      : googleConnected
                        ? 'is-connected'
                        : ''
              }`}
              disabled={syncStatus === 'syncing'}
              onClick={() => {
                if (googleConnected && !googleSessionExpired) {
                  void syncNow();
                } else {
                  setSettingsOpen(true);
                }
              }}
              title="Google Drive 동기화 상태 및 실행"
            >
              {syncStatus === 'syncing' ? (
                <RefreshCw size={15} className="sync-spin" />
              ) : syncStatus === 'offline' ? (
                <CloudOff size={15} />
              ) : googleSessionExpired || syncStatus === 'error' ? (
                <AlertCircle size={15} />
              ) : (
                <Cloud size={15} />
              )}
              <span>
                {!googleConnected
                  ? 'Google 동기화'
                  : syncStatus === 'syncing'
                    ? '동기화 중...'
                    : syncStatus === 'offline'
                      ? '오프라인'
                      : googleSessionExpired || syncStatus === 'error'
                        ? '재연결 필요'
                        : pendingSyncCount > 0
                          ? '동기화'
                          : '동기화됨'}
              </span>
              {googleConnected && pendingSyncCount > 0 && syncStatus !== 'syncing' && (
                <span className="sync-pill-count">{pendingSyncCount}</span>
              )}
            </button>

            <button
              type="button"
              id="btn-library-theme"
              className="icon-btn"
              onClick={() => setThemeMode(isDark ? 'light' : 'dark')}
              aria-label="테마 전환"
              title={isDark ? '라이트 모드' : '다크 모드'}
            >
              {isDark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
          </div>
        </header>

        <section className="library-content">
          <div className="library-section-heading">
            <h2>{activeFolderTitle}</h2>
            <div className="library-section-tools">
              <span className="library-section-meta">{filteredNotebooks.length}개 항목</span>
              {libraryFilter !== 'trash' && (
                <select
                  id="select-library-sort"
                  className="select-input library-sort-select"
                  value={settings.librarySort}
                  onChange={(e) => setLibrarySort(e.target.value as LibrarySort)}
                  aria-label="노트 정렬"
                >
                  {Object.entries(LIBRARY_SORT_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {libraryFilter === 'trash' && (
            <div className="trash-banner">
              <span className="trash-banner-text">
                <Trash2 size={15} />
                휴지통에 보관된 노트는 30일 후 자동으로 영구 삭제됩니다.
              </span>
              {trashedNotebooks.length > 0 && (
                <button
                  type="button"
                  id="btn-empty-trash"
                  className="btn btn-trash-purge"
                  style={{ flex: 'none', height: 30, padding: '0 12px' }}
                  onClick={() => {
                    if (
                      window.confirm(
                        `휴지통의 노트 ${trashedNotebooks.length}개를 모두 영구 삭제할까요?\n삭제 후에는 복구할 수 없습니다.`,
                      )
                    ) {
                      void emptyTrash();
                    }
                  }}
                >
                  휴지통 비우기
                </button>
              )}
            </div>
          )}

          {filteredNotebooks.length === 0 ? (
            libraryFilter === 'trash' ? (
              <div className="empty-library-state">
                <h3>휴지통이 비어 있습니다</h3>
                <p>삭제한 노트북은 30일간 보관되며 언제든 복원할 수 있습니다.</p>
              </div>
            ) : (
              <div className="empty-library-state">
                <h3>아직 열린 노트가 없습니다</h3>
                <p>
                  외부 하이퍼링크 PDF 다이어리를 불러오거나, 기본 속지 노트북 또는
                  하이퍼링크가 포함된 <strong>2027 기본 다이어리</strong>로 바로 필기를 시작해 보세요.
                </p>
                <div className="empty-library-cta">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setSampleDiaryOpen(true)}
                  >
                    <Sparkles size={15} /> 2027 기본 다이어리 만들기
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => pdfInputRef.current?.click()}
                  >
                    <FileUp size={15} /> PDF 불러오기
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setNewModalOpen(true)}
                  >
                    <Plus size={15} /> 빈 노트북 만들기
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="notebook-grid">
              {filteredNotebooks.map((nb) => (
                <NotebookCard
                  key={nb.id}
                  notebook={nb}
                  folders={folders}
                  onOpen={(id) => void openNotebook(id)}
                  onToggleFavorite={(id) => void toggleNotebookFavorite(id)}
                  onPinPrimaryDiary={(id) => void pinPrimaryDiary(id)}
                  onRename={(id, title) => void renameNotebook(id, title)}
                  onDuplicate={(id) => void duplicateNotebook(id)}
                  onMoveFolder={(id, fId) => void moveNotebookToFolder(id, fId)}
                  onUpdateTags={(id, tags) => void updateNotebookTags(id, tags)}
                  onTrash={(id) => void trashNotebook(id)}
                  onRestore={(id) => void restoreNotebook(id)}
                  onPermanentDelete={(id) => void permanentlyDeleteNotebook(id)}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      {calendarOpen && (
        <Suspense fallback={null}>
          <LibraryCalendarModal notebooks={notebooks} onClose={() => setCalendarOpen(false)} />
        </Suspense>
      )}

      {sampleDiaryOpen && (
        <SampleDiaryModal
          onClose={() => setSampleDiaryOpen(false)}
          onCreate={(orientation, layout) => {
            setSampleDiaryOpen(false);
            void createAndOpenSampleDiary(orientation, layout);
          }}
        />
      )}

      {newModalOpen && (
        <NewNotebookModal
          folders={folders}
          defaultFolderId={selectedFolderId}
          onClose={() => setNewModalOpen(false)}
          onCreateTemplate={async (params) => {
            await createNewNotebook(params);
          }}
          onImportPdf={async (file, folderId, tags) => {
            await importPdfFile(file, folderId, tags);
          }}
        />
      )}
    </div>
  );
}
