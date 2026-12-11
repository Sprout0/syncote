import { create } from 'zustand';
import {
  createFolder,
  createSampleDiaryNotebook,
  createTemplateNotebook,
  deleteFolder,
  deleteNotebook,
  deletePageData,
  importPdfNotebook,
  listFolders,
  listNotebooks,
  loadAppSettings,
  loadNotebookPages,
  renameFolder,
  saveAppSettings,
  savePageStrokes,
  setPrimaryDiary,
  updateNotebookMeta,
} from '../db/storage.ts';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import type {
  ActiveTool,
  AppSettings,
  EraserMode,
  Folder,
  NotebookMeta,
  PageData,
  PageRef,
  PaperTemplate,
  PenFavorite,
  PenKind,
  Stroke,
  ThemeMode,
  ToolbarDock,
  ViewMode,
} from '../types/schema.ts';
import {
  createId,
  duplicatePageRef,
  getTodayDateKey,
  insertTemplatePageAfter,
  reorderPages,
  rotateClockwise,
} from '../utils/pageOps.ts';

export type LibraryFilter = 'all' | 'favorites';

interface PageHistory {
  past: Stroke[][];
  future: Stroke[][];
}

const MAX_HISTORY_PER_PAGE = 50;

function applyThemeToDocument(themeMode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (themeMode === 'system') {
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
  } else {
    root.setAttribute('data-theme', themeMode);
  }
}

export interface AppState {
  initialized: boolean;
  loading: boolean;
  toastMessage: string | null;

  // Library
  folders: Folder[];
  notebooks: NotebookMeta[];
  selectedFolderId: string | null;
  libraryFilter: LibraryFilter;
  selectedTag: string | null;
  searchQuery: string;

  // Active editor
  activeNotebookId: string | null;
  currentPageId: string | null;
  pagesData: Record<string, PageData>;
  historyByPage: Record<string, PageHistory>;
  zoom: number;
  readOnlyMode: boolean;
  pageDrawerOpen: boolean;
  settingsOpen: boolean;
  linkReturnStack: string[];

  // Tooling & settings
  activeTool: ActiveTool;
  settings: AppSettings;

  // Actions
  initApp: () => Promise<void>;
  showToast: (msg: string) => void;
  clearToast: () => void;

  // Library actions
  setSelectedFolderId: (folderId: string | null) => void;
  setLibraryFilter: (filter: LibraryFilter) => void;
  setSelectedTag: (tag: string | null) => void;
  setSearchQuery: (query: string) => void;
  addFolder: (name: string) => Promise<void>;
  editFolderName: (folderId: string, name: string) => Promise<void>;
  removeFolder: (folderId: string) => Promise<void>;
  createNewNotebook: (params: {
    title: string;
    template: PaperTemplate;
    coverColor: string;
    folderId: string | null;
    tags: string[];
  }) => Promise<NotebookMeta>;
  importPdfFile: (file: File, folderId: string | null, tags?: string[]) => Promise<NotebookMeta>;
  createAndOpenSampleDiary: () => Promise<void>;
  openNotebook: (notebookId: string, targetPageId?: string) => Promise<void>;
  openTodayDiaryPage: () => Promise<void>;
  closeEditor: () => void;
  renameNotebook: (notebookId: string, title: string) => Promise<void>;
  moveNotebookToFolder: (notebookId: string, folderId: string | null) => Promise<void>;
  toggleNotebookFavorite: (notebookId: string) => Promise<void>;
  pinPrimaryDiary: (notebookId: string) => Promise<void>;
  removeNotebook: (notebookId: string) => Promise<void>;
  updateNotebookTags: (notebookId: string, tags: string[]) => Promise<void>;

  // Editor navigation & page actions
  setCurrentPageId: (pageId: string, pushReturnFrom?: string) => void;
  popLinkReturn: () => void;
  setViewMode: (mode: ViewMode) => Promise<void>;
  setZoom: (zoom: number) => void;
  setReadOnlyMode: (readOnly: boolean) => void;
  setPageDrawerOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  togglePageBookmark: (pageId: string) => Promise<void>;
  mapPageToTodayDate: (pageId: string) => Promise<void>;
  insertTemplatePage: (template: PaperTemplate, afterPageId?: string) => Promise<void>;
  duplicatePage: (pageId: string) => Promise<void>;
  rotatePage: (pageId: string) => Promise<void>;
  movePageOrder: (fromIndex: number, toIndex: number) => Promise<void>;
  deletePage: (pageId: string) => Promise<void>;

  // Stroke & undo/redo actions
  commitNewStroke: (pageId: string, stroke: Stroke) => void;
  replacePageStrokes: (pageId: string, nextStrokes: Stroke[], pushHistory?: boolean) => void;
  undo: (pageId?: string) => void;
  redo: (pageId?: string) => void;
  canUndo: (pageId?: string) => boolean;
  canRedo: (pageId?: string) => boolean;

  // Tool & preferences actions
  setActiveTool: (tool: ActiveTool) => void;
  updatePenConfig: (pen: PenKind, patch: Partial<AppSettings['penConfigs'][PenKind]>) => void;
  setEraserMode: (mode: EraserMode) => void;
  setEraserSize: (size: number) => void;
  setHighlighterOnlyEraser: (val: boolean) => void;
  setStraightLineHighlighter: (val: boolean) => void;
  applyPenFavorite: (fav: PenFavorite) => void;
  addCurrentPenToFavorites: () => void;
  removePenFavorite: (favId: string) => void;
  setThemeMode: (mode: ThemeMode) => void;
  setToolbarDock: (dock: ToolbarDock) => void;
  setPalmRejection: (val: boolean) => void;
  setPdfNightMode: (val: boolean) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

function schedulePageSave(notebookId: string, pageId: string, strokes: Stroke[]): void {
  const existing = saveTimers.get(pageId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    saveTimers.delete(pageId);
    void savePageStrokes(notebookId, pageId, strokes);
  }, 260);
  saveTimers.set(pageId, timer);
}

function updateSettingsAndPersist(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  updater: (prev: AppSettings) => AppSettings,
): void {
  const next = updater(get().settings);
  set({ settings: next });
  void saveAppSettings(next);
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  loading: false,
  toastMessage: null,

  folders: [],
  notebooks: [],
  selectedFolderId: null,
  libraryFilter: 'all',
  selectedTag: null,
  searchQuery: '',

  activeNotebookId: null,
  currentPageId: null,
  pagesData: {},
  historyByPage: {},
  zoom: 1,
  readOnlyMode: false,
  pageDrawerOpen: false,
  settingsOpen: false,
  linkReturnStack: [],

  activeTool: 'fountain',
  settings: DEFAULT_SETTINGS,

  initApp: async () => {
    if (get().initialized) return;
    set({ loading: true });
    try {
      const [settings, folders, notebooks] = await Promise.all([
        loadAppSettings(),
        listFolders(),
        listNotebooks(),
      ]);
      applyThemeToDocument(settings.themeMode);
      set({
        settings,
        folders,
        notebooks,
        initialized: true,
        loading: false,
      });
    } catch {
      set({ initialized: true, loading: false });
    }
  },

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = setTimeout(() => {
      set({ toastMessage: null });
      toastTimer = null;
    }, 3200);
  },

  clearToast: () => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: null });
  },

  setSelectedFolderId: (folderId) => set({ selectedFolderId: folderId }),
  setLibraryFilter: (libraryFilter) => set({ libraryFilter }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),

  addFolder: async (name) => {
    const created = await createFolder(name);
    set((s) => ({ folders: [...s.folders, created] }));
    get().showToast(`폴더 "${created.name}" 생성됨`);
  },

  editFolderName: async (folderId, name) => {
    await renameFolder(folderId, name);
    set((s) => ({
      folders: s.folders.map((f) => (f.id === folderId ? { ...f, name: name.trim() } : f)),
    }));
  },

  removeFolder: async (folderId) => {
    await deleteFolder(folderId);
    set((s) => ({
      folders: s.folders.filter((f) => f.id !== folderId),
      notebooks: s.notebooks.map((nb) =>
        nb.folderId === folderId ? { ...nb, folderId: null } : nb,
      ),
      selectedFolderId: s.selectedFolderId === folderId ? null : s.selectedFolderId,
    }));
    get().showToast('폴더를 삭제했습니다 (노트는 전체 목록으로 이동)');
  },

  createNewNotebook: async (params) => {
    const nb = await createTemplateNotebook(params);
    set((s) => ({ notebooks: [nb, ...s.notebooks] }));
    await get().openNotebook(nb.id, nb.pages[0]?.pageId);
    return nb;
  },

  importPdfFile: async (file, folderId, tags = []) => {
    set({ loading: true });
    try {
      const nb = await importPdfNotebook({
        fileName: file.name,
        blob: file,
        folderId,
        tags,
        markPrimaryIfNone: false,
      });
      set((s) => ({ notebooks: [nb, ...s.notebooks], loading: false }));
      await get().openNotebook(nb.id, nb.pages[0]?.pageId);
      return nb;
    } catch (err) {
      set({ loading: false });
      get().showToast('PDF 파일을 불러오지 못했습니다.');
      throw err;
    }
  },

  createAndOpenSampleDiary: async () => {
    set({ loading: true });
    try {
      const nb = await createSampleDiaryNotebook(get().selectedFolderId);
      set((s) => ({ notebooks: [nb, ...s.notebooks], loading: false }));
      const todayKey = getTodayDateKey();
      const targetPageId = nb.dateMap[todayKey] ?? nb.pages[0]?.pageId;
      await get().openNotebook(nb.id, targetPageId);
      get().showToast('오늘 날짜 페이지로 샘플 다이어리를 열었습니다.');
    } catch (err) {
      set({ loading: false });
      get().showToast('샘플 다이어리 생성 중 오류가 발생했습니다.');
      throw err;
    }
  },

  openNotebook: async (notebookId, targetPageId) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;

    const loadedPages = await loadNotebookPages(notebookId);
    const pagesRecord: Record<string, PageData> = {};
    for (const [k, v] of loadedPages.entries()) {
      pagesRecord[k] = v;
    }

    const resolvedPageId =
      targetPageId && nb.pages.some((p) => p.pageId === targetPageId)
        ? targetPageId
        : nb.lastOpenedPageId && nb.pages.some((p) => p.pageId === nb.lastOpenedPageId)
          ? nb.lastOpenedPageId
          : nb.pages[0]?.pageId ?? null;

    set({
      activeNotebookId: notebookId,
      currentPageId: resolvedPageId,
      pagesData: pagesRecord,
      historyByPage: {},
      zoom: 1,
      linkReturnStack: [],
      pageDrawerOpen: false,
    });

    if (resolvedPageId && nb.lastOpenedPageId !== resolvedPageId) {
      await updateNotebookMeta(notebookId, { lastOpenedPageId: resolvedPageId });
      set((s) => ({
        notebooks: s.notebooks.map((item) =>
          item.id === notebookId ? { ...item, lastOpenedPageId: resolvedPageId } : item,
        ),
      }));
    }
  },

  openTodayDiaryPage: async () => {
    const primary = get().notebooks.find((n) => n.isPrimaryDiary);
    if (!primary) return;
    const todayKey = getTodayDateKey();
    const mappedPageId = primary.dateMap[todayKey] ?? primary.lastOpenedPageId ?? primary.pages[0]?.pageId;
    await get().openNotebook(primary.id, mappedPageId);
  },

  closeEditor: () => {
    set({
      activeNotebookId: null,
      currentPageId: null,
      pagesData: {},
      historyByPage: {},
      linkReturnStack: [],
      pageDrawerOpen: false,
    });
  },

  renameNotebook: async (notebookId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const updated = await updateNotebookMeta(notebookId, { title: trimmed });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === notebookId ? updated : n)),
      }));
    }
  },

  moveNotebookToFolder: async (notebookId, folderId) => {
    const updated = await updateNotebookMeta(notebookId, { folderId });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === notebookId ? updated : n)),
      }));
    }
  },

  toggleNotebookFavorite: async (notebookId) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;
    const updated = await updateNotebookMeta(notebookId, { favorite: !nb.favorite });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === notebookId ? updated : n)),
      }));
    }
  },

  pinPrimaryDiary: async (notebookId) => {
    await setPrimaryDiary(notebookId);
    set((s) => ({
      notebooks: s.notebooks.map((n) => ({
        ...n,
        isPrimaryDiary: n.id === notebookId,
      })),
    }));
    get().showToast('대표 다이어리로 고정했습니다.');
  },

  removeNotebook: async (notebookId) => {
    await deleteNotebook(notebookId);
    set((s) => ({
      notebooks: s.notebooks.filter((n) => n.id !== notebookId),
      activeNotebookId: s.activeNotebookId === notebookId ? null : s.activeNotebookId,
    }));
    get().showToast('노트북을 삭제했습니다.');
  },

  updateNotebookTags: async (notebookId, tags) => {
    const updated = await updateNotebookMeta(notebookId, { tags });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === notebookId ? updated : n)),
      }));
    }
  },

  setCurrentPageId: (pageId, pushReturnFrom) => {
    const activeId = get().activeNotebookId;
    set((s) => ({
      currentPageId: pageId,
      linkReturnStack: pushReturnFrom
        ? [...s.linkReturnStack, pushReturnFrom]
        : s.linkReturnStack,
    }));
    if (activeId) {
      void updateNotebookMeta(activeId, { lastOpenedPageId: pageId });
      set((s) => ({
        notebooks: s.notebooks.map((n) =>
          n.id === activeId ? { ...n, lastOpenedPageId: pageId } : n,
        ),
      }));
    }
  },

  popLinkReturn: () => {
    const stack = get().linkReturnStack;
    if (stack.length === 0) return;
    const previousPageId = stack[stack.length - 1];
    set({
      currentPageId: previousPageId,
      linkReturnStack: stack.slice(0, -1),
    });
  },

  setViewMode: async (viewMode) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;
    const updated = await updateNotebookMeta(activeId, { viewMode });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === activeId ? updated : n)),
      }));
    }
  },

  setZoom: (zoom) => {
    const clamped = Math.max(0.5, Math.min(4, Math.round(zoom * 100) / 100));
    set({ zoom: clamped });
  },

  setReadOnlyMode: (readOnlyMode) => set({ readOnlyMode }),
  setPageDrawerOpen: (pageDrawerOpen) => set({ pageDrawerOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),

  togglePageBookmark: async (pageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const nextPages = nb.pages.map((p) =>
      p.pageId === pageId ? { ...p, bookmarked: !p.bookmarked } : p,
    );
    const updated = await updateNotebookMeta(nb.id, { pages: nextPages });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
      }));
    }
  },

  mapPageToTodayDate: async (pageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const todayKey = getTodayDateKey();
    const nextDateMap = { ...nb.dateMap, [todayKey]: pageId };
    const updated = await updateNotebookMeta(nb.id, { dateMap: nextDateMap });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
      }));
      get().showToast(`오늘(${todayKey}) 바로가기 페이지로 지정했습니다.`);
    }
  },

  insertTemplatePage: async (template, afterPageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const targetId = afterPageId ?? get().currentPageId;
    const idx = nb.pages.findIndex((p) => p.pageId === targetId);
    const afterIdx = idx >= 0 ? idx : nb.pages.length - 1;
    const { pages: nextPages, inserted } = insertTemplatePageAfter(nb.pages, afterIdx, template);
    const updated = await updateNotebookMeta(nb.id, {
      pages: nextPages,
      lastOpenedPageId: inserted.pageId,
    });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
        currentPageId: inserted.pageId,
      }));
      get().showToast('새 속지 페이지를 추가했습니다.');
    }
  },

  duplicatePage: async (pageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const idx = nb.pages.findIndex((p) => p.pageId === pageId);
    if (idx < 0) return;
    const { pages: nextPages, duplicated } = duplicatePageRef(nb.pages, idx);
    if (!duplicated) return;

    const sourceStrokes = get().pagesData[pageId]?.strokes ?? [];
    const clonedStrokes = sourceStrokes.map((st) => ({ ...st, id: createId('stk') }));
    const savedPage = await savePageStrokes(nb.id, duplicated.pageId, clonedStrokes);
    const updated = await updateNotebookMeta(nb.id, { pages: nextPages });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
        pagesData: { ...s.pagesData, [duplicated.pageId]: savedPage },
        currentPageId: duplicated.pageId,
      }));
      get().showToast('페이지를 복제했습니다.');
    }
  },

  rotatePage: async (pageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const nextPages: PageRef[] = nb.pages.map((p) =>
      p.pageId === pageId ? { ...p, rotation: rotateClockwise(p.rotation) } : p,
    );
    const updated = await updateNotebookMeta(nb.id, { pages: nextPages });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
      }));
    }
  },

  movePageOrder: async (fromIndex, toIndex) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const nextPages = reorderPages(nb.pages, fromIndex, toIndex);
    const updated = await updateNotebookMeta(nb.id, { pages: nextPages });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
      }));
    }
  },

  deletePage: async (pageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb || nb.pages.length <= 1) {
      get().showToast('최소 1개의 페이지가 필요합니다.');
      return;
    }
    const idx = nb.pages.findIndex((p) => p.pageId === pageId);
    if (idx < 0) return;
    const nextPages = nb.pages.filter((p) => p.pageId !== pageId);
    const fallbackPage = nextPages[Math.min(idx, nextPages.length - 1)];

    await deletePageData(pageId);
    const updated = await updateNotebookMeta(nb.id, {
      pages: nextPages,
      lastOpenedPageId: fallbackPage.pageId,
    });

    if (updated) {
      set((s) => {
        const nextPagesData = { ...s.pagesData };
        delete nextPagesData[pageId];
        return {
          notebooks: s.notebooks.map((n) => (n.id === nb.id ? updated : n)),
          pagesData: nextPagesData,
          currentPageId: s.currentPageId === pageId ? fallbackPage.pageId : s.currentPageId,
        };
      });
      get().showToast('페이지를 삭제했습니다.');
    }
  },

  commitNewStroke: (pageId, stroke) => {
    const existingStrokes = get().pagesData[pageId]?.strokes ?? [];
    get().replacePageStrokes(pageId, [...existingStrokes, stroke], true);
  },

  replacePageStrokes: (pageId, nextStrokes, pushHistory = true) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;

    const prevPageData = get().pagesData[pageId];
    const prevStrokes = prevPageData?.strokes ?? [];
    const prevHistory = get().historyByPage[pageId] ?? { past: [], future: [] };

    const nextHistory = pushHistory
      ? {
          past: [...prevHistory.past, prevStrokes].slice(-MAX_HISTORY_PER_PAGE),
          future: [],
        }
      : prevHistory;

    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: Date.now(),
      strokes: nextStrokes,
      elements: prevPageData?.elements,
    };

    set((s) => ({
      currentPageId: pageId,
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHistory },
    }));

    schedulePageSave(activeId, pageId, nextStrokes);
  },

  undo: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    const activeId = get().activeNotebookId;
    if (!pageId || !activeId) return;

    const hist = get().historyByPage[pageId];
    if (!hist || hist.past.length === 0) return;

    const currentStrokes = get().pagesData[pageId]?.strokes ?? [];
    const previousStrokes = hist.past[hist.past.length - 1];
    const nextHist: PageHistory = {
      past: hist.past.slice(0, -1),
      future: [currentStrokes, ...hist.future].slice(0, MAX_HISTORY_PER_PAGE),
    };

    const prevPageData = get().pagesData[pageId];
    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: Date.now(),
      strokes: previousStrokes,
      elements: prevPageData?.elements,
    };

    set((s) => ({
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHist },
    }));

    schedulePageSave(activeId, pageId, previousStrokes);
  },

  redo: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    const activeId = get().activeNotebookId;
    if (!pageId || !activeId) return;

    const hist = get().historyByPage[pageId];
    if (!hist || hist.future.length === 0) return;

    const currentStrokes = get().pagesData[pageId]?.strokes ?? [];
    const nextStrokes = hist.future[0];
    const nextHist: PageHistory = {
      past: [...hist.past, currentStrokes].slice(-MAX_HISTORY_PER_PAGE),
      future: hist.future.slice(1),
    };

    const prevPageData = get().pagesData[pageId];
    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: Date.now(),
      strokes: nextStrokes,
      elements: prevPageData?.elements,
    };

    set((s) => ({
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHist },
    }));

    schedulePageSave(activeId, pageId, nextStrokes);
  },

  canUndo: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    if (!pageId) return false;
    const hist = get().historyByPage[pageId];
    return Boolean(hist && hist.past.length > 0);
  },

  canRedo: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    if (!pageId) return false;
    const hist = get().historyByPage[pageId];
    return Boolean(hist && hist.future.length > 0);
  },

  setActiveTool: (activeTool) => set({ activeTool, readOnlyMode: false }),

  updatePenConfig: (pen, patch) => {
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      penConfigs: {
        ...prev.penConfigs,
        [pen]: { ...prev.penConfigs[pen], ...patch },
      },
    }));
  },

  setEraserMode: (eraserMode) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, eraserMode }));
  },

  setEraserSize: (eraserSize) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, eraserSize }));
  },

  setHighlighterOnlyEraser: (highlighterOnlyEraser) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, highlighterOnlyEraser }));
  },

  setStraightLineHighlighter: (straightLineHighlighter) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, straightLineHighlighter }));
  },

  applyPenFavorite: (fav) => {
    set({ activeTool: fav.tool, readOnlyMode: false });
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      straightLineHighlighter:
        fav.tool === 'highlighter' && typeof fav.straightLine === 'boolean'
          ? fav.straightLine
          : prev.straightLineHighlighter,
      penConfigs: {
        ...prev.penConfigs,
        [fav.tool]: {
          color: fav.color,
          size: fav.size,
          opacity: fav.opacity,
        },
      },
    }));
  },

  addCurrentPenToFavorites: () => {
    const tool = get().activeTool;
    if (tool === 'eraser' || tool === 'hand') {
      get().showToast('펜 도구를 선택한 상태에서 즐겨찾기에 추가할 수 있습니다.');
      return;
    }
    const cfg = get().settings.penConfigs[tool];
    const currentFavs = get().settings.penFavorites;
    if (currentFavs.length >= 8) {
      get().showToast('즐겨찾기 펜은 최대 8개까지 저장할 수 있습니다.');
      return;
    }
    const labelMap: Record<PenKind, string> = {
      fountain: '만년필',
      ballpoint: '볼펜',
      brush: '브러시',
      highlighter: '형광펜',
    };
    const nextFav: PenFavorite = {
      id: createId('fav'),
      label: labelMap[tool],
      tool,
      color: cfg.color,
      size: cfg.size,
      opacity: cfg.opacity,
      straightLine:
        tool === 'highlighter' ? get().settings.straightLineHighlighter : undefined,
    };
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      penFavorites: [...prev.penFavorites, nextFav],
    }));
    get().showToast('현재 펜을 즐겨찾기에 저장했습니다.');
  },

  removePenFavorite: (favId) => {
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      penFavorites: prev.penFavorites.filter((f) => f.id !== favId),
    }));
  },

  setThemeMode: (themeMode) => {
    applyThemeToDocument(themeMode);
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, themeMode }));
  },

  setToolbarDock: (toolbarDock) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, toolbarDock }));
  },

  setPalmRejection: (palmRejection) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, palmRejection }));
  },

  setPdfNightMode: (pdfNightMode) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, pdfNightMode }));
  },
}));
