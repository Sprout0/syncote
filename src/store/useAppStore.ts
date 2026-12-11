import { create } from 'zustand';
import {
  addSticker,
  createFolder,
  createSampleDiaryNotebook,
  createTemplateNotebook,
  deleteFolder,
  deleteNotebook,
  deletePageData,
  deleteSticker,
  importPdfNotebook,
  listFolders,
  listNotebooks,
  listStickers,
  loadAppSettings,
  loadNotebookPages,
  renameFolder,
  saveAppSettings,
  savePageData,
  setPrimaryDiary,
  updateNotebookMeta,
} from '../db/storage.ts';
import { DEFAULT_SETTINGS, DEFAULT_STICKERS } from '../db/defaults.ts';
import type {
  ActiveTool,
  AppSettings,
  ClipboardPayload,
  EraserMode,
  Folder,
  LassoSelection,
  NotebookMeta,
  PageData,
  PageElement,
  PageRef,
  PaperTemplate,
  PenFavorite,
  PenKind,
  SPenButtonAction,
  StickerElement,
  StickerItem,
  Stroke,
  TapePattern,
  TextDefaultsConfig,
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

interface PageSnapshot {
  strokes: Stroke[];
  elements: PageElement[];
}

interface PageHistory {
  past: PageSnapshot[];
  future: PageSnapshot[];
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

export interface ZoomBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RecropTarget {
  pageId: string;
  elementId: string;
  dataUrl: string;
}

export interface AppState {
  initialized: boolean;
  loading: boolean;
  toastMessage: string | null;

  // Library
  folders: Folder[];
  notebooks: NotebookMeta[];
  stickers: StickerItem[];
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
  stickerDrawerOpen: boolean;
  zoomWindowOpen: boolean;
  zoomBox: ZoomBox;
  linkReturnStack: string[];

  // Selection, editing & modals (Milestone 2)
  lassoSelection: LassoSelection | null;
  clipboard: ClipboardPayload | null;
  editingTextId: string | null;
  selectedElementId: string | null;
  pendingCropFile: File | null;
  recropTarget: RecropTarget | null;

  // Tooling & settings
  activeTool: ActiveTool;
  lastPenTool: PenKind;
  sPenOneShotArmed: boolean;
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
  setStickerDrawerOpen: (open: boolean) => void;
  setZoomWindowOpen: (open: boolean) => void;
  setZoomBox: (box: ZoomBox) => void;
  togglePageBookmark: (pageId: string) => Promise<void>;
  mapPageToTodayDate: (pageId: string) => Promise<void>;
  mergeDateMap: (notebookId: string, entries: Record<string, string>) => Promise<void>;
  insertTemplatePage: (template: PaperTemplate, afterPageId?: string) => Promise<void>;
  duplicatePage: (pageId: string) => Promise<void>;
  rotatePage: (pageId: string) => Promise<void>;
  movePageOrder: (fromIndex: number, toIndex: number) => Promise<void>;
  deletePage: (pageId: string) => Promise<void>;

  // Stroke, elements & undo/redo actions
  commitNewStroke: (pageId: string, stroke: Stroke) => void;
  replacePageStrokes: (pageId: string, nextStrokes: Stroke[], pushHistory?: boolean) => void;
  applyPageSnapshot: (
    pageId: string,
    nextStrokes: Stroke[],
    nextElements: PageElement[],
    pushHistory?: boolean,
  ) => void;
  addPageElement: (pageId: string, element: PageElement) => void;
  updatePageElement: (
    pageId: string,
    elementId: string,
    patch: Partial<PageElement>,
    pushHistory?: boolean,
  ) => void;
  deletePageElement: (pageId: string, elementId: string) => void;
  toggleMaskingTapeReveal: (pageId: string, elementId: string) => void;
  setAllTapesRevealed: (pageId: string, revealed: boolean) => void;
  undo: (pageId?: string) => void;
  redo: (pageId?: string) => void;
  canUndo: (pageId?: string) => boolean;
  canRedo: (pageId?: string) => boolean;

  // Selection, clipboard, stickers, crop
  setLassoSelection: (sel: LassoSelection | null) => void;
  setClipboard: (payload: ClipboardPayload | null) => void;
  pasteClipboardToPage: (pageId?: string) => void;
  setEditingTextId: (id: string | null) => void;
  setSelectedElementId: (id: string | null) => void;
  setPendingCropFile: (file: File | null) => void;
  setRecropTarget: (target: RecropTarget | null) => void;
  addCustomSticker: (item: StickerItem) => Promise<void>;
  removeCustomSticker: (id: string) => Promise<void>;
  placeStickerOnPage: (
    pageId: string,
    sticker: StickerItem,
    pos?: { x: number; y: number },
  ) => void;

  // Tool & preferences actions
  setActiveTool: (tool: ActiveTool) => void;
  toggleEraserWithSPen: () => void;
  toggleSPenOneShot: () => void;
  setSPenOneShotArmed: (armed: boolean) => void;
  updatePenConfig: (pen: PenKind, patch: Partial<AppSettings['penConfigs'][PenKind]>) => void;
  setEraserMode: (mode: EraserMode) => void;
  setEraserSize: (size: number) => void;
  setHighlighterOnlyEraser: (val: boolean) => void;
  setStraightLineHighlighter: (val: boolean) => void;
  setShapeSnapEnabled: (val: boolean) => void;
  setSPenButtonAction: (action: SPenButtonAction) => void;
  setZoomWindowScale: (scale: number) => void;
  setTapeColor: (color: string) => void;
  setTapePattern: (pattern: TapePattern) => void;
  updateTextDefaults: (patch: Partial<TextDefaultsConfig>) => void;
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

function schedulePageSave(
  notebookId: string,
  pageId: string,
  strokes: Stroke[],
  elements: PageElement[],
): void {
  const existing = saveTimers.get(pageId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    saveTimers.delete(pageId);
    void savePageData(notebookId, pageId, strokes, elements);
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

const PEN_TOOL_LABELS: Record<PenKind, string> = {
  fountain: '만년필',
  ballpoint: '볼펜',
  brush: '브러시',
  highlighter: '형광펜',
};

function isPenKind(t: ActiveTool): t is PenKind {
  return t === 'fountain' || t === 'ballpoint' || t === 'brush' || t === 'highlighter';
}

const DEFAULT_ZOOM_BOX: ZoomBox = { x: 0.08, y: 0.16, w: 0.34, h: 0.14 };

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  loading: false,
  toastMessage: null,

  folders: [],
  notebooks: [],
  stickers: DEFAULT_STICKERS,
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
  stickerDrawerOpen: false,
  zoomWindowOpen: false,
  zoomBox: DEFAULT_ZOOM_BOX,
  linkReturnStack: [],

  lassoSelection: null,
  clipboard: null,
  editingTextId: null,
  selectedElementId: null,
  pendingCropFile: null,
  recropTarget: null,

  activeTool: 'fountain',
  lastPenTool: 'fountain',
  sPenOneShotArmed: false,
  settings: DEFAULT_SETTINGS,

  initApp: async () => {
    if (get().initialized || get().loading) return;
    set({ loading: true });
    try {
      const [settings, folders, notebooks, stickers] = await Promise.all([
        loadAppSettings().catch(() => DEFAULT_SETTINGS),
        listFolders().catch(() => []),
        listNotebooks().catch(() => []),
        listStickers().catch(() => DEFAULT_STICKERS),
      ]);
      applyThemeToDocument(settings.themeMode);
      set({
        settings,
        folders,
        notebooks,
        stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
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
      stickerDrawerOpen: false,
      zoomWindowOpen: false,
      lassoSelection: null,
      editingTextId: null,
      selectedElementId: null,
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
    const mappedPageId =
      primary.dateMap[todayKey] ?? primary.lastOpenedPageId ?? primary.pages[0]?.pageId;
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
      stickerDrawerOpen: false,
      zoomWindowOpen: false,
      lassoSelection: null,
      editingTextId: null,
      selectedElementId: null,
      pendingCropFile: null,
      recropTarget: null,
      sPenOneShotArmed: false,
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
      lassoSelection: s.lassoSelection?.pageId === pageId ? s.lassoSelection : null,
      editingTextId: null,
      selectedElementId: null,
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

  setReadOnlyMode: (readOnlyMode) =>
    set((s) => ({
      readOnlyMode,
      lassoSelection: null,
      editingTextId: null,
      selectedElementId: null,
      sPenOneShotArmed: readOnlyMode ? false : s.sPenOneShotArmed,
    })),

  setPageDrawerOpen: (pageDrawerOpen) =>
    set((s) => ({
      pageDrawerOpen,
      stickerDrawerOpen: pageDrawerOpen ? false : s.stickerDrawerOpen,
    })),

  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),

  setStickerDrawerOpen: (stickerDrawerOpen) =>
    set((s) => ({
      stickerDrawerOpen,
      pageDrawerOpen: stickerDrawerOpen ? false : s.pageDrawerOpen,
    })),

  setZoomWindowOpen: (zoomWindowOpen) => set({ zoomWindowOpen }),
  setZoomBox: (zoomBox) => set({ zoomBox }),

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

  mergeDateMap: async (notebookId, entries) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;
    const nextDateMap = { ...nb.dateMap, ...entries };
    const updated = await updateNotebookMeta(notebookId, { dateMap: nextDateMap });
    if (updated) {
      set((s) => ({
        notebooks: s.notebooks.map((n) => (n.id === notebookId ? updated : n)),
      }));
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

    const srcData = get().pagesData[pageId];
    const clonedStrokes = (srcData?.strokes ?? []).map((st) => ({ ...st, id: createId('stk') }));
    const clonedElements = (srcData?.elements ?? []).map((el) => ({ ...el, id: createId('el') }));
    const savedPage = await savePageData(nb.id, duplicated.pageId, clonedStrokes, clonedElements);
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
    const existing = get().pagesData[pageId];
    const existingStrokes = existing?.strokes ?? [];
    const existingElements = existing?.elements ?? [];
    get().applyPageSnapshot(pageId, [...existingStrokes, stroke], existingElements, true);
  },

  replacePageStrokes: (pageId, nextStrokes, pushHistory = true) => {
    const existingElements = get().pagesData[pageId]?.elements ?? [];
    get().applyPageSnapshot(pageId, nextStrokes, existingElements, pushHistory);
  },

  applyPageSnapshot: (pageId, nextStrokes, nextElements, pushHistory = true) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;

    const prevPageData = get().pagesData[pageId];
    const prevSnapshot: PageSnapshot = {
      strokes: prevPageData?.strokes ?? [],
      elements: prevPageData?.elements ?? [],
    };
    const prevHistory = get().historyByPage[pageId] ?? { past: [], future: [] };

    const nextHistory: PageHistory = pushHistory
      ? {
          past: [...prevHistory.past, prevSnapshot].slice(-MAX_HISTORY_PER_PAGE),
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
      elements: nextElements,
    };

    set((s) => ({
      currentPageId: pageId,
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHistory },
    }));

    schedulePageSave(activeId, pageId, nextStrokes, nextElements);
  },

  addPageElement: (pageId, element) => {
    const prev = get().pagesData[pageId];
    const strokes = prev?.strokes ?? [];
    const elements = prev?.elements ?? [];
    get().applyPageSnapshot(pageId, strokes, [...elements, element], true);
  },

  updatePageElement: (pageId, elementId, patch, pushHistory = false) => {
    const prev = get().pagesData[pageId];
    const strokes = prev?.strokes ?? [];
    const elements = prev?.elements ?? [];
    const nextElements = elements.map((el) =>
      el.id === elementId ? ({ ...el, ...patch } as PageElement) : el,
    );
    get().applyPageSnapshot(pageId, strokes, nextElements, pushHistory);
  },

  deletePageElement: (pageId, elementId) => {
    const prev = get().pagesData[pageId];
    const strokes = prev?.strokes ?? [];
    const elements = prev?.elements ?? [];
    const nextElements = elements.filter((el) => el.id !== elementId);
    if (nextElements.length === elements.length) return;
    get().applyPageSnapshot(pageId, strokes, nextElements, true);
    set((s) => ({
      editingTextId: s.editingTextId === elementId ? null : s.editingTextId,
      selectedElementId: s.selectedElementId === elementId ? null : s.selectedElementId,
    }));
  },

  toggleMaskingTapeReveal: (pageId, elementId) => {
    const prev = get().pagesData[pageId];
    const elements = prev?.elements ?? [];
    const target = elements.find((el) => el.id === elementId && el.kind === 'tape');
    if (!target || target.kind !== 'tape') return;
    get().updatePageElement(
      pageId,
      elementId,
      { revealed: !target.revealed },
      false,
    );
  },

  setAllTapesRevealed: (pageId, revealed) => {
    const prev = get().pagesData[pageId];
    const strokes = prev?.strokes ?? [];
    const elements = prev?.elements ?? [];
    const nextElements = elements.map((el) =>
      el.kind === 'tape' ? { ...el, revealed } : el,
    );
    get().applyPageSnapshot(pageId, strokes, nextElements, false);
  },

  undo: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    const activeId = get().activeNotebookId;
    if (!pageId || !activeId) return;

    const hist = get().historyByPage[pageId];
    if (!hist || hist.past.length === 0) return;

    const prevPageData = get().pagesData[pageId];
    const currentSnapshot: PageSnapshot = {
      strokes: prevPageData?.strokes ?? [],
      elements: prevPageData?.elements ?? [],
    };
    const previousSnapshot = hist.past[hist.past.length - 1];
    const nextHist: PageHistory = {
      past: hist.past.slice(0, -1),
      future: [currentSnapshot, ...hist.future].slice(0, MAX_HISTORY_PER_PAGE),
    };

    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: Date.now(),
      strokes: previousSnapshot.strokes,
      elements: previousSnapshot.elements,
    };

    set((s) => ({
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHist },
      lassoSelection: null,
    }));

    schedulePageSave(activeId, pageId, previousSnapshot.strokes, previousSnapshot.elements);
  },

  redo: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    const activeId = get().activeNotebookId;
    if (!pageId || !activeId) return;

    const hist = get().historyByPage[pageId];
    if (!hist || hist.future.length === 0) return;

    const prevPageData = get().pagesData[pageId];
    const currentSnapshot: PageSnapshot = {
      strokes: prevPageData?.strokes ?? [],
      elements: prevPageData?.elements ?? [],
    };
    const nextSnapshot = hist.future[0];
    const nextHist: PageHistory = {
      past: [...hist.past, currentSnapshot].slice(-MAX_HISTORY_PER_PAGE),
      future: hist.future.slice(1),
    };

    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: Date.now(),
      strokes: nextSnapshot.strokes,
      elements: nextSnapshot.elements,
    };

    set((s) => ({
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHist },
      lassoSelection: null,
    }));

    schedulePageSave(activeId, pageId, nextSnapshot.strokes, nextSnapshot.elements);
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

  setLassoSelection: (lassoSelection) => set({ lassoSelection }),
  setClipboard: (clipboard) => set({ clipboard }),

  pasteClipboardToPage: (targetPageId) => {
    const pageId = targetPageId ?? get().currentPageId;
    const clip = get().clipboard;
    if (!pageId || !clip) return;
    if (clip.strokes.length === 0 && clip.elements.length === 0) return;

    const prev = get().pagesData[pageId];
    const existingStrokes = prev?.strokes ?? [];
    const existingElements = prev?.elements ?? [];

    const dx = 0.03;
    const dy = 0.03;
    const newStrokes = clip.strokes.map((st) => {
      const pts = st.points.map((pt) => ({
        ...pt,
        x: Math.min(1, pt.x + dx),
        y: Math.min(1, pt.y + dy),
      }));
      return {
        ...st,
        id: createId('stk'),
        points: pts,
        bbox: [
          Math.min(1, st.bbox[0] + dx),
          Math.min(1, st.bbox[1] + dy),
          Math.min(1, st.bbox[2] + dx),
          Math.min(1, st.bbox[3] + dy),
        ] as [number, number, number, number],
      };
    });
    const newElements = clip.elements.map((el) => ({
      ...el,
      id: createId('el'),
      x: Math.min(0.9, el.x + dx),
      y: Math.min(0.9, el.y + dy),
    })) as PageElement[];

    get().applyPageSnapshot(
      pageId,
      [...existingStrokes, ...newStrokes],
      [...existingElements, ...newElements],
      true,
    );
    get().showToast('복사한 항목을 붙여넣었습니다.');
  },

  setEditingTextId: (editingTextId) => set({ editingTextId }),
  setSelectedElementId: (selectedElementId) => set({ selectedElementId }),
  setPendingCropFile: (pendingCropFile) => set({ pendingCropFile }),
  setRecropTarget: (recropTarget) => set({ recropTarget }),

  addCustomSticker: async (item) => {
    await addSticker(item);
    set((s) => ({ stickers: [item, ...s.stickers] }));
    get().showToast(`스티커 "${item.name}"을(를) 스티커북에 저장했습니다.`);
  },

  removeCustomSticker: async (id) => {
    await deleteSticker(id);
    set((s) => ({ stickers: s.stickers.filter((st) => st.id !== id) }));
  },

  placeStickerOnPage: (pageId, sticker, pos) => {
    const w = 0.16;
    const aspect = sticker.aspectRatio > 0 ? sticker.aspectRatio : 1;
    // Assume standard A4 ratio ~0.707 so normalized h preserves sticker aspect cleanly
    const h = Math.max(0.05, Math.min(0.4, (w / aspect) * 0.707));
    const x = pos ? Math.max(0, Math.min(1 - w, pos.x - w / 2)) : 0.42;
    const y = pos ? Math.max(0, Math.min(1 - h, pos.y - h / 2)) : 0.35;

    const el: StickerElement = {
      id: createId('el'),
      kind: 'sticker',
      x,
      y,
      w,
      h,
      rotation: 0,
      stickerKind: sticker.kind,
      dataUrl: sticker.dataUrl,
      strokes: sticker.strokes,
    };
    get().addPageElement(pageId, el);
    set({
      selectedElementId: el.id,
      stickerDrawerOpen: false,
    });
  },

  setActiveTool: (activeTool) =>
    set((s) => ({
      activeTool,
      lastPenTool: isPenKind(activeTool) ? activeTool : s.lastPenTool,
      readOnlyMode: false,
      sPenOneShotArmed: false,
      lassoSelection: activeTool === 'lasso' ? s.lassoSelection : null,
      editingTextId: activeTool === 'text' ? s.editingTextId : null,
    })),

  toggleEraserWithSPen: () => {
    const curr = get().activeTool;
    if (curr === 'eraser') {
      const target = get().lastPenTool || 'fountain';
      get().setActiveTool(target);
      get().showToast(`S펜 버튼: ${PEN_TOOL_LABELS[target]}(으)로 전환`);
    } else {
      if (isPenKind(curr)) {
        set({ lastPenTool: curr });
      }
      get().setActiveTool('eraser');
      get().showToast('S펜 버튼: 지우개로 전환');
    }
  },

  toggleSPenOneShot: () => {
    if (get().activeTool === 'eraser') {
      set({ sPenOneShotArmed: false });
      return;
    }
    const next = !get().sPenOneShotArmed;
    set({ sPenOneShotArmed: next });
    get().showToast(
      next
        ? 'S펜 1회 지우기 대기 — 문지르면 자동으로 펜으로 복귀합니다'
        : 'S펜 1회 지우기 취소',
    );
  },

  setSPenOneShotArmed: (sPenOneShotArmed) => set({ sPenOneShotArmed }),

  updatePenConfig: (pen, patch) => {
    const normalizedPatch = { ...patch };
    if (typeof normalizedPatch.size === 'number' && Number.isFinite(normalizedPatch.size)) {
      const min = pen === 'highlighter' ? 4 : 0.5;
      const max = pen === 'highlighter' ? 60 : 24;
      normalizedPatch.size =
        Math.round(Math.max(min, Math.min(max, normalizedPatch.size)) * 10) / 10;
    }
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      penConfigs: {
        ...prev.penConfigs,
        [pen]: { ...prev.penConfigs[pen], ...normalizedPatch },
      },
    }));
  },

  setEraserMode: (eraserMode) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, eraserMode }));
  },

  setEraserSize: (eraserSize) => {
    const nextSize = Number.isFinite(eraserSize)
      ? Math.round(Math.max(2, Math.min(80, eraserSize)) * 10) / 10
      : get().settings.eraserSize;
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, eraserSize: nextSize }));
  },

  setHighlighterOnlyEraser: (highlighterOnlyEraser) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, highlighterOnlyEraser }));
  },

  setStraightLineHighlighter: (straightLineHighlighter) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, straightLineHighlighter }));
  },

  setShapeSnapEnabled: (shapeSnapEnabled) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, shapeSnapEnabled }));
  },

  setSPenButtonAction: (sPenButtonAction) => {
    set({ sPenOneShotArmed: false });
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, sPenButtonAction }));
  },

  setZoomWindowScale: (zoomWindowScale) => {
    const clamped = Math.max(1.5, Math.min(3.5, zoomWindowScale));
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, zoomWindowScale: clamped }));
  },

  setTapeColor: (tapeColor) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, tapeColor }));
  },

  setTapePattern: (tapePattern) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, tapePattern }));
  },

  updateTextDefaults: (patch) => {
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      textDefaults: { ...prev.textDefaults, ...patch },
    }));
  },

  applyPenFavorite: (fav) => {
    set({
      activeTool: fav.tool,
      lastPenTool: fav.tool,
      readOnlyMode: false,
      sPenOneShotArmed: false,
    });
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
    if (
      tool !== 'fountain' &&
      tool !== 'ballpoint' &&
      tool !== 'brush' &&
      tool !== 'highlighter'
    ) {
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
