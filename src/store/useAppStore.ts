import { create } from 'zustand';
import {
  addStickers,
  countSyncQueue,
  createFolder,
  createSampleDiaryNotebook,
  createTemplateNotebook,
  deleteFolder,
  deleteNotebook,
  deletePageData,
  deleteStickers,
  getNotebookMeta,
  getSyncMeta,
  hydratePageFromStorage,
  importPdfNotebook,
  listFolders,
  listNotebooks,
  listStickers,
  loadAppSettings,
  loadNotebookPages,
  loadStoredPage,
  migrateInlinePageImages,
  pruneUnusedAssets,
  renameFolder,
  saveAppSettings,
  saveLeftoverChanges,
  savePageData,
  setPrimaryDiary,
  setFolderColor,
  setStickerCategory,
  updateNotebookMeta,
  type NotebookPatch,
} from '../db/storage.ts';
import { deletePagesFrom, duplicateNotebook, PageTransferError, transferPages } from '../db/pageTransfer.ts';
import { DEFAULT_SETTINGS, DEFAULT_STICKERS } from '../db/defaults.ts';
import { computeFittedNormalizedBox } from '../engine/imageOptimize.ts';
import {
  recompressStoredImages,
  type BatchRecompressProgress,
  type BatchRecompressReport,
} from '../engine/storageDiagnostics.ts';
import { stampPageChanges } from '../engine/pageChanges.ts';
import { forgetUnsaved, noteUnsaved, readUnsaved } from '../engine/unsavedJournal.ts';
import { addUnseenChanges } from '../sync/conflictMerge.ts';
import { tellOtherTabs, type TabChange } from '../utils/otherTabs.ts';
import {
  moveElementInStack,
  setElementBelowInk,
  setElementsBelowInk,
  type ElementOrderAction,
} from '../engine/elementOrder.ts';
import { clearCachedCalendarEvents, markMonthEventsStale } from '../sync/calendarClient.ts';
import { DriveApiError } from '../sync/driveClient.ts';
import {
  GoogleUnreachableError,
  clearGoogleSession,
  fetchGoogleUserProfile,
  getConfiguredClientId,
  isSessionValid,
  loadStoredGoogleSession,
  requestGoogleAccessToken,
  revokeGoogleToken,
  saveGoogleSession,
  type GoogleSession,
} from '../sync/googleAuth.ts';
import { clampZoom } from '../engine/zoomAnchor.ts';
import { isLocked, withLock } from '../engine/elementLock.ts';
import { normalizeToolbarLayout } from '../engine/toolbarLayout.ts';
import { pushRecentColor as pushRecentColorToList } from '../engine/colorSampling.ts';
import type { SearchRect } from '../engine/pageSearch.ts';
import type { DiaryLayout, DiaryOrientation } from '../engine/sampleDiary.ts';
import { getTracker, withEntry, withHabits } from '../engine/tracker.ts';
import {
  SessionStash,
  addTab,
  filterValidTabs,
  loadStoredTabs,
  pageSignature,
  pruneStaleHistoryByPage,
  removeTab,
  restorableHistory,
  storeTabs,
} from '../engine/notebookTabs.ts';

const PEN_KIND_LABELS: Record<PenKind, string> = {
  fountain: '만년필',
  ballpoint: '볼펜',
  brush: '브러시',
  highlighter: '형광펜',
};

export type SettingsTab = 'display' | 'pen' | 'toolbar' | 'sync' | 'backup' | 'storage';
import {
  DRIVE_ROOT_META_KEY,
  type DriveRootMeta,
  runIncrementalSync,
} from '../sync/syncEngine.ts';
import { readStableGoogleEmail, readStableGoogleSetup } from '../sync/stableGoogleSetup.ts';
import type {
  ActiveTool,
  NotebookTracker,
  TrackerHabit,
  AppSettings,
  ClipboardPayload,
  EraserMode,
  Folder,
  GoogleUserProfile,
  ImageQualityPreset,
  LassoSelection,
  NotebookMeta,
  PageData,
  PageElement,
  LibrarySort,
  PageFitMode,
  PageRef,
  PaperTemplate,
  PenFavorite,
  PenKind,
  SPenButtonAction,
  StickerElement,
  StickerItem,
  Stroke,
  SyncStatus,
  TapePattern,
  TextDefaultsConfig,
  ThemeMode,
  ToolbarLayoutEntry,
  ToolbarDock,
  ViewMode,
} from '../types/schema.ts';
import {
  TRASH_RETENTION_MS,
  createId,
  duplicatePageRef,
  getEffectivePageDimensionsPt,
  getTodayDateKey,
  insertTemplatePageAfter,
  reorderPages,
  rotateClockwise,
  createTemplatePageRef,
  type PagePosition,
} from '../utils/pageOps.ts';
import { nextCoverColor } from '../utils/coverColor.ts';

export type LibraryFilter = 'all' | 'favorites' | 'trash';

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

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface SearchHighlight {
  pageId: string;
  rects: SearchRect[];
  key: number;
}

export interface AppState {
  initialized: boolean;
  loading: boolean;
  /** The notebooks could not be read at the start */
  loadFailed: boolean;
  /** Starts the app again with a new version, once there is one */
  applyUpdate: (() => void) | null;
  toastMessage: string | null;
  /** Optional button on the toast (e.g. 되돌리기) */
  toastAction: ToastAction | null;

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
  /** Tab shown when the settings dialog opens */
  /** null: none chosen yet (the first one, or the list on phones) */
  settingsTab: SettingsTab | null;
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
  /** Tool that was active right before the image tool was picked (restored after inserting). */
  toolBeforeImage: ActiveTool | null;
  sPenOneShotArmed: boolean;
  settings: AppSettings;

  // Actions
  initApp: () => Promise<void>;
  showToast: (msg: string, action?: ToastAction) => void;
  clearToast: () => void;

  // Library actions
  setSelectedFolderId: (folderId: string | null) => void;
  setLibraryFilter: (filter: LibraryFilter) => void;
  setSelectedTag: (tag: string | null) => void;
  setSearchQuery: (query: string) => void;
  addFolder: (name: string) => Promise<void>;
  editFolderName: (folderId: string, name: string) => Promise<void>;
  setFolderColor: (folderId: string, color: string | null) => Promise<void>;
  removeFolder: (folderId: string) => Promise<void>;
  createNewNotebook: (params: {
    title: string;
    template: PaperTemplate;
    coverColor: string;
    folderId: string | null;
    tags: string[];
  }) => Promise<NotebookMeta>;
  importPdfFile: (file: File, folderId: string | null, tags?: string[]) => Promise<NotebookMeta>;
  createAndOpenSampleDiary: (orientation?: DiaryOrientation, layout?: DiaryLayout) => Promise<void>;
  openNotebook: (notebookId: string, targetPageId?: string) => Promise<void>;
  openTodayDiaryPage: () => Promise<void>;
  closeEditor: () => void;
  /** Opens a fresh page in the 빠른 메모 notebook (made on first use) */
  openQuickMemo: () => Promise<void>;
  /** Shows what a restore (or anything else outside the store) put in the database */
  reloadLibrary: () => Promise<void>;
  /** Notebooks shown as tabs above the editor (left → right) */
  openTabIds: string[];
  closeNotebookTab: (notebookId: string) => Promise<void>;
  renameNotebook: (notebookId: string, title: string) => Promise<void>;
  duplicateNotebook: (notebookId: string) => Promise<void>;
  /** Habit / mood tracker: set one cell (habit done 1/0, mood 1–5 or 0 to clear) */
  setTrackerEntry: (notebookId: string, key: string, value: number) => Promise<void>;
  /** Tracker dialogs: choose a block to insert, or edit the habit list */
  trackerDialog: 'insert' | 'habits' | null;
  setTrackerDialog: (dialog: 'insert' | 'habits' | null) => void;
  saveTrackerHabits: (notebookId: string, habits: TrackerHabit[]) => Promise<void>;
  /** Library cover preview (first page incl. handwriting) */
  setNotebookThumbnail: (notebookId: string, dataUrl: string) => Promise<void>;
  moveNotebookToFolder: (notebookId: string, folderId: string | null) => Promise<void>;
  toggleNotebookFavorite: (notebookId: string) => Promise<void>;
  pinPrimaryDiary: (notebookId: string) => Promise<void>;
  removeNotebook: (notebookId: string) => Promise<void>;
  trashNotebook: (notebookId: string) => Promise<void>;
  restoreNotebook: (notebookId: string) => Promise<void>;
  permanentlyDeleteNotebook: (notebookId: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  updateNotebookTags: (notebookId: string, tags: string[]) => Promise<void>;

  // Editor navigation & page actions
  setCurrentPageId: (pageId: string, pushReturnFrom?: string) => void;
  popLinkReturn: () => void;
  setViewMode: (mode: ViewMode) => Promise<void>;
  setZoom: (zoom: number) => void;
  setReadOnlyMode: (readOnly: boolean) => void;
  setPageDrawerOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsTab: (tab: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab | null) => void;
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
  deletePages: (pageIds: string[]) => Promise<void>;
  /** Moves or copies pages of the open notebook; false if nothing was changed */
  transferSelectedPages: (params: {
    targetId: string;
    pageIds: string[];
    position: PagePosition;
    mode: 'copy' | 'move';
  }) => Promise<boolean>;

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
  reorderPageElement: (pageId: string, elementId: string, action: ElementOrderAction) => void;
  setPageElementBelowInk: (pageId: string, elementId: string, belowInk: boolean) => void;
  setElementsLocked: (pageId: string, ids: string[], locked: boolean) => void;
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
  /** Same without a message, for adding many */
  addCustomStickers: (items: StickerItem[]) => Promise<void>;
  moveStickersToCategory: (ids: string[], category: string) => Promise<void>;
  removeCustomStickers: (ids: string[]) => Promise<void>;
  placeStickerOnPage: (
    pageId: string,
    sticker: StickerItem,
    pos?: { x: number; y: number },
  ) => void;

  // Tool & preferences actions
  setActiveTool: (tool: ActiveTool) => void;
  /** After an image insert/cancel, go back to the pen (or other tool) used before the image tool. */
  restoreToolAfterImageInsert: () => void;
  toggleEraserWithSPen: () => void;
  toggleSPenOneShot: () => void;
  setSPenOneShotArmed: (armed: boolean) => void;
  updatePenConfig: (pen: PenKind, patch: Partial<AppSettings['penConfigs'][PenKind]>) => void;
  setEraserMode: (mode: EraserMode) => void;
  setEraserSize: (size: number) => void;
  setHighlighterOnlyEraser: (val: boolean) => void;
  setStraightLineHighlighter: (val: boolean) => void;
  setShapeSnapEnabled: (val: boolean) => void;
  setScribbleEraseEnabled: (val: boolean) => void;
  setShowDiaryEvents: (val: boolean) => void;
  setSPenButtonAction: (action: SPenButtonAction) => void;
  setImageQualityPreset: (preset: ImageQualityPreset) => void;
  recompressExistingImages: (
    preset: ImageQualityPreset,
    onProgress?: (p: BatchRecompressProgress) => void,
  ) => Promise<BatchRecompressReport>;
  pruneOrphanAssetsNow: () => Promise<number>;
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
  setPageFitMode: (mode: PageFitMode) => void;
  setLibrarySort: (sort: LibrarySort) => void;
  pushRecentColor: (color: string) => void;
  /** Pen waiting for the next tap on a page to take its colour (eyedropper) */
  eyedropperTarget: PenKind | null;
  setEyedropperTarget: (pen: PenKind | null) => void;
  applyEyedropperColor: (color: string) => void;
  /** Search hit to mark on a page; `key` changes on every tap so the same hit re-flashes */
  searchHighlight: SearchHighlight | null;
  setSearchHighlight: (hit: Omit<SearchHighlight, 'key'> | null) => void;
  setToolbarLayout: (layout: ToolbarLayoutEntry[]) => void;

  calendarDrawerOpen: boolean;
  googleUser: GoogleUserProfile | null;
  googleConnected: boolean;
  googleSessionExpired: boolean;
  syncStatus: SyncStatus;
  pendingSyncCount: number;
  lastSyncedAt: number | null;
  lastSyncSummary: string | null;
  syncError: string | null;

  /** Writing that could not be saved: the device is full, or another error. Retried until it works */
  saveProblem: 'full' | 'failed' | null;
  /** @returns true if everything is saved now */
  retryFailedSaves: () => Promise<boolean>;
  /** Another browser tab saved something */
  applyOtherTabChange: (change: TabChange) => Promise<void>;

  setCalendarDrawerOpen: (open: boolean) => void;
  setGoogleClientId: (clientId: string) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  connectGoogleAccount: () => Promise<boolean>;
  /** Another browser tab signed in or out: they share one Google session */
  handleGoogleSessionChange: () => void;
  disconnectGoogleAccount: (opts?: { revoke?: boolean }) => Promise<void>;
  syncNow: (opts?: { silent?: boolean }) => Promise<boolean>;
  refreshPendingSyncCount: () => Promise<number>;
  handleOnlineStatusChange: () => void;
  getValidGoogleToken: (opts?: { interactive?: boolean }) => Promise<string | null>;
}

interface PendingSaveEntry {
  notebookId: string;
  pageId: string;
  strokes: Stroke[];
  elements: PageElement[];
  deletedIds?: Record<string, number>;
  /** When the first change that is not saved yet was made */
  since: number;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

/** Position / zoom / undo history of notebooks you switched away from (see notebookTabs.ts) */
const sessionStash = new SessionStash<PageHistory, string>();
/** Latest openNotebook call; an older call that finishes later must not win (fast tab taps) */
let openNotebookSeq = 0;

function stashActiveSession(state: {
  activeNotebookId: string | null;
  currentPageId: string | null;
  zoom: number;
  historyByPage: Record<string, PageHistory>;
  linkReturnStack: string[];
  pagesData: Record<string, PageData>;
}): void {
  const id = state.activeNotebookId;
  if (!id) return;
  const signatures: Record<string, string> = {};
  for (const pageId of Object.keys(state.historyByPage)) {
    signatures[pageId] = pageSignature(state.pagesData[pageId]);
  }
  sessionStash.put(id, {
    currentPageId: state.currentPageId,
    zoom: state.zoom,
    historyByPage: state.historyByPage,
    linkReturnStack: state.linkReturnStack,
    signatures,
  });
}

/** Test hook: forget stashed notebook sessions */
export function resetNotebookSessionsForTests(): void {
  sessionStash.clear();
}
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingSavePayloads = new Map<string, PendingSaveEntry>();
/** The latest contents of each page that are not known to be saved */
const newestSaves = new Map<string, PendingSaveEntry>();
/** Saves being written right now, by page */
const runningPageSaves = new Map<string, Promise<unknown>>();
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;

function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function clearAutoSyncTimer(): void {
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
}

function scheduleAutoSync(delayMs = 2500): void {
  const st = useAppStore.getState();
  void st.refreshPendingSyncCount();
  if (!st.googleConnected || st.googleSessionExpired || !st.settings.autoSyncEnabled) {
    clearAutoSyncTimer();
    return;
  }
  if (!isNavigatorOnline()) {
    clearAutoSyncTimer();
    if (st.syncStatus !== 'syncing' && st.syncStatus !== 'offline') {
      useAppStore.setState({ syncStatus: 'offline' });
    }
    return;
  }
  clearAutoSyncTimer();
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    const latest = useAppStore.getState();
    if (
      latest.googleConnected &&
      !latest.googleSessionExpired &&
      latest.settings.autoSyncEnabled &&
      isNavigatorOnline()
    ) {
      void latest.syncNow({ silent: true });
    }
  }, delayMs);
}

/** Waits after a sync that failed, longer each time; the last one repeats */
const SYNC_RETRY_MS = [15_000, 60_000, 300_000];
let failedSyncs = 0;

const SAVE_RETRY_MS = 5000;
let saveRetryTimer: ReturnType<typeof setTimeout> | null = null;

const isStorageFull = (err: unknown): boolean => {
  const { name, inner } = (err ?? {}) as { name?: string; inner?: { name?: string } };
  return name === 'QuotaExceededError' || inner?.name === 'QuotaExceededError';
};

function reportSaveProblem(err: unknown): void {
  useAppStore.setState({ saveProblem: isStorageFull(err) ? 'full' : 'failed' });
  saveRetryTimer ??= setTimeout(() => {
    saveRetryTimer = null;
    void useAppStore.getState().retryFailedSaves();
  }, SAVE_RETRY_MS);
}

/** A failed save stays pending, unless newer contents are waiting. @returns false if it failed */
async function writePageSave(entry: PendingSaveEntry): Promise<boolean> {
  const { notebookId, pageId, strokes, elements, deletedIds } = entry;
  let page: PageData | undefined;
  let saved = true;
  try {
    page = await savePageData(notebookId, pageId, strokes, elements, deletedIds);
  } catch (err) {
    saved = false;
    reportSaveProblem(err);
  }
  if (newestSaves.get(pageId) === entry) {
    if (saved) {
      newestSaves.delete(pageId);
      forgetUnsaved(pageId);
    } else pendingSavePayloads.set(pageId, entry);
  }
  if (saved) {
    // Every unsaved page is one entry: with the last one written, the problem is over
    if (newestSaves.size === 0 && useAppStore.getState().saveProblem) {
      useAppStore.setState({ saveProblem: null });
    }
    tellOtherTabs({ notebookId, pageIds: [pageId] });
    if (page && page.strokes !== strokes) await showStoredChanges(page);
  }
  return saved;
}

/** Adds what the stored page has and the page on screen does not (from another tab or a sync) */
async function showStoredChanges(stored: PageData): Promise<void> {
  const page = await hydratePageFromStorage(stored);
  useAppStore.setState((s) => {
    if (s.activeNotebookId !== page.notebookId) return s;
    const mine = s.pagesData[page.pageId];
    const next = mine ? addUnseenChanges(mine, page) : page;
    if (!next) return s;
    // Undoing would take the other changes away as well
    const historyByPage = { ...s.historyByPage };
    delete historyByPage[page.pageId];
    return { pagesData: { ...s.pagesData, [page.pageId]: next }, historyByPage };
  });
}

/**
 * Pages just read from the database, for the open notebook. What was written since `before` (the
 * pages on screen when reading began) may be missing in them and is added.
 */
function withNewerWriting(
  loaded: ReadonlyMap<string, PageData>,
  before: Record<string, PageData>,
): Record<string, PageData> {
  const out = Object.fromEntries(loaded);
  for (const [pageId, mine] of Object.entries(useAppStore.getState().pagesData)) {
    if (mine === before[pageId] && !newestSaves.has(pageId)) continue;
    out[pageId] = out[pageId] ? (addUnseenChanges(mine, out[pageId]) ?? mine) : mine;
  }
  return out;
}

/** Test hook: the app ended, and nothing of its unsaved pages is in memory any more */
export function resetPageSavesForTests(): void {
  for (const timer of saveTimers.values()) clearTimeout(timer);
  if (saveRetryTimer) clearTimeout(saveRetryTimer);
  saveRetryTimer = null;
  clearAutoSyncTimer();
  for (const map of [saveTimers, pendingSavePayloads, newestSaves, runningPageSaves]) map.clear();
}

/** @returns false if something could not be saved */
export async function flushPendingPageSaves(): Promise<boolean> {
  const stopTimers = () => {
    for (const timer of saveTimers.values()) clearTimeout(timer);
    saveTimers.clear();
  };
  stopTimers();
  while (runningPageSaves.size > 0) {
    await Promise.all(runningPageSaves.values());
    stopTimers(); // of ink written meanwhile
  }
  const entries = Array.from(pendingSavePayloads.values());
  if (entries.length === 0) return true;
  pendingSavePayloads.clear();

  const saved = await Promise.all(entries.map(writePageSave));
  scheduleAutoSync();
  return saved.every(Boolean);
}

const SAVE_DELAY_MS = 260;
/**
 * The whole page is written each time, which briefly blocks the pen when there is a lot on it.
 * Such a page is written in a longer pause, provided the change is safe in the journal till then.
 */
const FULL_PAGE_SAVE_DELAY_MS = 1200;
const FULL_PAGE_POINTS = 8000;

function schedulePageSave(
  notebookId: string,
  pageId: string,
  strokes: Stroke[],
  elements: PageElement[],
  deletedIds?: Record<string, number>,
): void {
  const existing = saveTimers.get(pageId);
  if (existing) clearTimeout(existing);
  const since = newestSaves.get(pageId)?.since ?? useAppStore.getState().pagesData[pageId]?.updatedAt ?? Date.now();
  const entry: PendingSaveEntry = { notebookId, pageId, strokes, elements, deletedIds, since };
  pendingSavePayloads.set(pageId, entry);
  newestSaves.set(pageId, entry);
  const isSafe = noteUnsaved(entry, since);
  const isFull = strokes.reduce((n, s) => n + s.points.length, 0) > FULL_PAGE_POINTS;
  const timer = setTimeout(() => {
    saveTimers.delete(pageId);
    pendingSavePayloads.delete(pageId);
    const running = writePageSave(entry).then((saved) => {
      if (saved) scheduleAutoSync();
      if (runningPageSaves.get(pageId) === running) runningPageSaves.delete(pageId);
    });
    runningPageSaves.set(pageId, running);
  }, isSafe && isFull ? FULL_PAGE_SAVE_DELAY_MS : SAVE_DELAY_MS);
  saveTimers.set(pageId, timer);
}

/** Drops a page's not-yet-written save and waits for one being written (before deleting the page) */
async function settlePageSave(pageId: string): Promise<void> {
  const timer = saveTimers.get(pageId);
  if (timer) clearTimeout(timer);
  saveTimers.delete(pageId);
  pendingSavePayloads.delete(pageId);
  newestSaves.delete(pageId);
  forgetUnsaved(pageId);
  await runningPageSaves.get(pageId);
}

/**
 * Saves a notebook change and shows it. Only the changed fields are copied into memory: other
 * fields may hold newer changes that are still being saved.
 */
async function patchNotebook(
  notebookId: string,
  patch: NotebookPatch,
  extra?: (s: AppState) => Partial<AppState>,
): Promise<NotebookMeta | undefined> {
  let fields: (keyof NotebookMeta)[] = [];
  const updated = await updateNotebookMeta(notebookId, (current) => {
    const next = typeof patch === 'function' ? patch(current) : patch;
    fields = Object.keys(next) as (keyof NotebookMeta)[];
    return next;
  });
  if (!updated) return undefined;
  const changes = Object.fromEntries(
    [...fields, 'updatedAt' as const, 'changedAt' as const].map((f) => [f, updated[f]]),
  );
  useAppStore.setState((s) => ({
    notebooks: s.notebooks.map((n) => (n.id === notebookId ? { ...n, ...changes } : n)),
    ...extra?.(s),
  }));
  // Covers are drawn by each tab itself
  if (fields.some((f) => f !== 'thumbnailDataUrl')) tellOtherTabs({ notebookId });
  scheduleAutoSync();
  return updated;
}

/** Page added by 빠른 메모, removed again if it is still blank when the notebook is closed */
let quickMemoPage: { notebookId: string; pageId: string } | null = null;
let quickMemoCleanup: Promise<void> | null = null;
let quickMemoOpening: Promise<void> | null = null;

const isBlankPage = (ref: PageRef | undefined, data: PageData | undefined): boolean =>
  ref?.sourceType === 'template' &&
  !ref.bookmarked &&
  !data?.strokes.length &&
  !data?.elements?.length;

async function openQuickMemoPage(): Promise<void> {
  const { getState: get, setState: set } = useAppStore;
  await quickMemoCleanup;
  await flushPendingPageSaves();
  let memo = get().notebooks.find((n) => n.isQuickMemo && !n.trashedAt);
  let pageId: string | undefined;
  if (memo) {
    const last = memo.pages.at(-1);
    const saved = await loadNotebookPages(memo.id);
    if (last && isBlankPage(last, saved.get(last.pageId))) {
      pageId = last.pageId;
    } else {
      const added = createTemplatePageRef('lined');
      await patchNotebook(memo.id, (cur) => ({ pages: [...cur.pages, added] }));
      pageId = added.pageId;
    }
  } else {
    memo = await createTemplateNotebook({
      title: '빠른 메모',
      template: 'lined',
      coverColor: nextCoverColor(get().notebooks),
      isQuickMemo: true,
    });
    pageId = memo.pages[0].pageId;
    const created = memo;
    set((s) => ({ notebooks: [created, ...s.notebooks] }));
    tellOtherTabs({});
    scheduleAutoSync();
  }
  await get().openNotebook(memo.id, pageId);
  quickMemoPage = { notebookId: memo.id, pageId };
}

function discardUnusedQuickMemoPage(state: AppState): void {
  const memo = quickMemoPage;
  if (!memo || state.activeNotebookId !== memo.notebookId) return;
  quickMemoPage = null;
  const { notebookId, pageId } = memo;
  const nb = state.notebooks.find((n) => n.id === notebookId);
  const ref = nb?.pages.find((p) => p.pageId === pageId);
  if (!nb || nb.pages.length <= 1 || !isBlankPage(ref, state.pagesData[pageId])) return;
  const cleanup = (async () => {
    await settlePageSave(pageId);
    await deletePageData(pageId, notebookId);
    await patchNotebook(notebookId, (cur) => {
      const pages = cur.pages.filter((p) => p.pageId !== pageId);
      return {
        pages,
        dateMap: Object.fromEntries(Object.entries(cur.dateMap).filter(([, id]) => id !== pageId)),
        lastOpenedPageId: pages.at(-1)?.pageId,
      };
    });
  })()
    .catch(() => undefined)
    .finally(() => {
      if (quickMemoCleanup === cleanup) quickMemoCleanup = null;
    });
  quickMemoCleanup = cleanup;
}

/** Page moves and deletions run one at a time, so quick taps cannot remove the last page */
let pageJobs: Promise<unknown> = Promise.resolve();

function queuePageJob<T>(run: () => Promise<T>): Promise<T> {
  const job = pageJobs.then(run);
  pageJobs = job.catch(() => undefined);
  return job;
}

async function redrawCover(nb: NotebookMeta): Promise<void> {
  try {
    const { drawStoredCover } = await import('../engine/notebookCover.ts');
    const url = await drawStoredCover(nb);
    // Undone or changed again meanwhile: that change draws its own cover
    const now = useAppStore.getState().notebooks.find((n) => n.id === nb.id);
    if (url && now?.pages[0]?.pageId === nb.pages[0].pageId) {
      await useAppStore.getState().setNotebookThumbnail(nb.id, url);
    }
  } catch {
    // Only a preview: the old cover stays
  }
}

/** Shows notebooks whose pages were changed in the database (page moves and deletions) */
async function showStoredPages(
  notebookIds: string[],
  opts: { goTo?: string; history?: Record<string, PageHistory> } = {},
): Promise<void> {
  const metas = new Map<string, NotebookMeta>();
  for (const id of notebookIds) {
    const meta = await getNotebookMeta(id);
    if (meta) metas.set(id, meta);
  }
  const activeId = useAppStore.getState().activeNotebookId;
  const active = activeId ? metas.get(activeId) : undefined;
  // The editor redraws the cover of the open notebook
  const newCovers = useAppStore.getState().notebooks.flatMap((nb) => {
    const meta = metas.get(nb.id);
    return meta && nb.id !== activeId && meta.pages[0]?.pageId !== nb.pages[0]?.pageId ? [meta] : [];
  });
  const loaded = active ? await loadNotebookPages(active.id) : null;
  useAppStore.setState((s) => {
    const notebooks = s.notebooks.map((n) => {
      const meta = metas.get(n.id);
      if (!meta) return n;
      const { pages, dateMap, lastOpenedPageId, updatedAt, changedAt } = meta;
      return { ...n, pages, dateMap, lastOpenedPageId, updatedAt, changedAt };
    });
    if (!active || !loaded || s.activeNotebookId !== active.id) return { notebooks };
    const pagesData: Record<string, PageData> = {};
    const historyByPage: Record<string, PageHistory> = {};
    for (const { pageId } of active.pages) {
      // Pages in memory may hold newer ink than the database
      const data = s.pagesData[pageId] ?? loaded.get(pageId);
      if (data) pagesData[pageId] = data;
      const history = s.historyByPage[pageId] ?? opts.history?.[pageId];
      if (history) historyByPage[pageId] = history;
    }
    const wanted = opts.goTo ?? s.currentPageId;
    const stays = active.pages.some((p) => p.pageId === wanted);
    return {
      notebooks,
      pagesData,
      historyByPage,
      currentPageId: stays ? wanted : (active.lastOpenedPageId ?? active.pages[0].pageId),
      ...(stays && !opts.goTo ? {} : { lassoSelection: null, editingTextId: null, selectedElementId: null }),
    };
  });
  for (const nb of newCovers) void redrawCover(nb);
  for (const id of notebookIds) tellOtherTabs({ notebookId: id });
  scheduleAutoSync();
}

const UNSAVED_INK = '방금 쓴 내용을 저장하지 못했습니다. 저장 공간을 확인해 주세요.';

async function deletePagesNow(pageIds: string[]): Promise<void> {
  const { getState: get } = useAppStore;
  const notebookId = get().activeNotebookId;
  if (!notebookId) return;
  const what = pageIds.length > 1 ? `${pageIds.length}쪽을` : '페이지를';
  const history = get().historyByPage;
  try {
    // For undo; a full storage must not stop a deletion
    await flushPendingPageSaves();
    const result = await deletePagesFrom(notebookId, pageIds);
    if (!result) return;
    await Promise.all(pageIds.map(settlePageSave));
    await showStoredPages([notebookId]);
    get().showToast(`${what} 삭제했습니다.`, {
      label: '되돌리기',
      run: () => undoPageJob(result.undo, [notebookId], pageIds, history),
    });
  } catch (err) {
    get().showToast(err instanceof PageTransferError ? err.message : `${what} 삭제하지 못했습니다.`);
  }
}

function undoPageJob(
  undo: () => Promise<boolean>,
  notebookIds: string[],
  pageIds: string[],
  history: Record<string, PageHistory>,
): void {
  const { getState: get } = useAppStore;
  void queuePageJob(async () => {
    await flushPendingPageSaves();
    if (!(await undo())) {
      get().showToast('그 뒤에 바뀐 내용이 있어 되돌리지 않았습니다.');
      return;
    }
    const first = get().activeNotebookId === notebookIds[0] ? firstOf(await getNotebookMeta(notebookIds[0]), pageIds) : undefined;
    await showStoredPages(notebookIds, { goTo: first, history });
    get().showToast(pageIds.length > 1 ? `${pageIds.length}쪽을 되돌렸습니다.` : '페이지를 되돌렸습니다.');
  }).catch(() => get().showToast('페이지를 되돌리지 못했습니다.'));
}

const firstOf = (nb: NotebookMeta | undefined, pageIds: string[]): string | undefined =>
  nb?.pages.find((p) => pageIds.includes(p.pageId))?.pageId;

/** Optimistic tracker update (taps feel instant), then saved + queued for sync */
async function persistTracker(
  get: () => AppState,
  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  notebookId: string,
  tracker: NotebookTracker,
): Promise<void> {
  set((s) => ({
    notebooks: s.notebooks.map((n) => (n.id === notebookId ? { ...n, tracker } : n)),
  }));
  // Called without await from taps: a failed write is reported, never left unhandled.
  // The in-memory record stays and goes out with the next save (it writes the whole tracker).
  const updated = await updateNotebookMeta(notebookId, { tracker: getTrackerFrom(get, notebookId) }).catch(
    () => {
      get().showToast('트래커 기록을 저장하지 못했습니다.');
      return null;
    },
  );
  if (updated) {
    // Keep the in-memory notebook (it may already hold a newer tap); only take the save time
    set((s) => ({
      notebooks: s.notebooks.map((n) => (n.id === notebookId ? { ...n, updatedAt: updated.updatedAt } : n)),
    }));
    scheduleAutoSync();
  }
}

/** Latest in-memory tracker (a newer tap may have landed while saving) */
function getTrackerFrom(get: () => AppState, notebookId: string): NotebookTracker {
  return getTracker(get().notebooks.find((n) => n.id === notebookId));
}

/** Drops tabs of notebooks that were trashed or deleted */
function pruneTabs(get: () => AppState, set: (partial: Partial<AppState>) => void): void {
  const tabs = filterValidTabs(get().openTabIds, get().notebooks);
  if (tabs.length !== get().openTabIds.length) {
    storeTabs(tabs);
    set({ openTabIds: tabs });
  }
  for (const nb of get().notebooks) if (nb.trashedAt) sessionStash.drop(nb.id);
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

function isAuthStatusError(err: unknown): boolean {
  if (err instanceof DriveApiError) {
    return err.status === 401 || err.status === 403;
  }
  const status = (err as { status?: number } | null | undefined)?.status;
  return status === 401 || status === 403;
}

function formatSyncSummary(res: {
  uploadedCount: number;
  downloadedCount: number;
  mergedConflicts: number;
  deletedCount: number;
}): string {
  const parts: string[] = [];
  if (res.uploadedCount > 0) parts.push(`업로드 ${res.uploadedCount}`);
  if (res.downloadedCount > 0) parts.push(`다운로드 ${res.downloadedCount}`);
  if (res.mergedConflicts > 0) parts.push(`병합 ${res.mergedConflicts}`);
  if (res.deletedCount > 0) parts.push(`삭제 ${res.deletedCount}`);
  return parts.length > 0 ? parts.join(' · ') : '최신 상태';
}

/** Called on every sign-in in a Google window, before the session is saved */
function handleGoogleSignIn(previousEmail: string | undefined, email: string | undefined): void {
  // Events of one account must never be shown to another; an unknown account may be another one
  if (email && email === previousEmail) markMonthEventsStale();
  else clearCachedCalendarEvents();
}

/** The token renewal running in the background, shared by everything that needs a token meanwhile */
let silentTokenRequest: { forToken: string; promise: ReturnType<typeof requestGoogleAccessToken> } | null = null;

function requestSilentToken(clientId: string, stored: GoogleSession | null) {
  const forToken = stored?.accessToken ?? '';
  if (silentTokenRequest?.forToken !== forToken) {
    const promise = requestGoogleAccessToken(clientId, {
      prompt: '',
      loginHint: stored?.user.email ?? readStableGoogleEmail(),
    }).finally(() => {
      if (silentTokenRequest?.promise === promise) silentTokenRequest = null;
    });
    silentTokenRequest = { forToken, promise };
  }
  return silentTokenRequest!.promise;
}

async function ensureValidAccessToken(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  opts?: { interactive?: boolean; throwIfUnreachable?: boolean },
): Promise<string | null> {
  const stored = loadStoredGoogleSession();
  const clientId = getConfiguredClientId(get().settings.googleClientId) || stored?.clientId || '';

  if (stored && isSessionValid(stored)) {
    return stored.accessToken;
  }

  if (!isNavigatorOnline()) {
    if (stored) {
      set({
        googleUser: stored.user,
        googleConnected: true,
        googleSessionExpired: true,
        syncStatus: 'offline',
      });
    }
    return null;
  }

  if (!clientId) {
    if (stored) {
      set({
        googleUser: stored.user,
        googleConnected: true,
        googleSessionExpired: true,
      });
    }
    if (opts?.interactive) {
      throw new Error('Google OAuth 클라이언트 ID를 먼저 설정해 주세요.');
    }
    return null;
  }

  if (!stored && !opts?.interactive) {
    return null;
  }

  /** The account was disconnected or changed while a token was renewed in the background */
  const isSuperseded = () => {
    if (opts?.interactive) return false;
    const now = loadStoredGoogleSession();
    return !now || now.user.email !== stored?.user.email;
  };

  try {
    const tokenRes = opts?.interactive
      ? await requestGoogleAccessToken(clientId, {
          prompt: 'select_account',
          loginHint: stored?.user.email ?? readStableGoogleEmail(),
        })
      : await requestSilentToken(clientId, stored);
    if (isSuperseded()) return null;
    let user = stored?.user;
    if (!user || opts?.interactive) {
      const profile = await fetchGoogleUserProfile(tokenRes.accessToken).catch(() => null);
      handleGoogleSignIn(stored?.user.email, profile?.email);
      user = profile ?? stored?.user ?? { email: 'google-user' };
    }
    saveGoogleSession({
      accessToken: tokenRes.accessToken,
      expiresAt: tokenRes.expiresAt,
      user,
      clientId,
      scope: tokenRes.scope,
    });
    set({
      googleUser: user,
      googleConnected: true,
      googleSessionExpired: false,
      syncError: null,
    });
    return tokenRes.accessToken;
  } catch (err) {
    // The sign-in may still be good: not a reason to ask for a new one
    if (err instanceof GoogleUnreachableError && !opts?.interactive) {
      if (opts?.throwIfUnreachable && !isSuperseded()) throw err;
      return null;
    }
    if (stored && !isSuperseded()) {
      set({
        googleUser: stored.user,
        googleConnected: true,
        googleSessionExpired: true,
        syncError: 'Google 인증 세션이 만료되었습니다. 다시 연결해 주세요.',
      });
    }
    if (opts?.interactive) {
      throw err;
    }
    return null;
  }
}

async function reloadLocalDataAfterSync(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<number> {
  const [folders, notebooks, stickers, pendingSyncCount] = await Promise.all([
    listFolders().catch(() => get().folders),
    listNotebooks().catch(() => get().notebooks),
    listStickers().catch(() => get().stickers),
    countSyncQueue().catch(() => 0),
  ]);

  const activeId = get().activeNotebookId;
  if (activeId) {
    const activeNb = notebooks.find((n) => n.id === activeId);
    if (!activeNb || activeNb.trashedAt) {
      set({
        folders,
        notebooks,
        stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
        pendingSyncCount,
        activeNotebookId: null,
        currentPageId: null,
        pagesData: {},
        historyByPage: {},
        calendarDrawerOpen: false,
        pageDrawerOpen: false,
        stickerDrawerOpen: false,
        zoomWindowOpen: false,
        lassoSelection: null,
        editingTextId: null,
        selectedElementId: null,
      });
      sessionStash.drop(activeId);
      pruneTabs(get, set);
      get().showToast(
        !activeNb
          ? '원격에서 삭제된 노트북이 닫혔습니다.'
          : '다른 기기에서 휴지통으로 이동된 노트북이 닫혔습니다.',
      );
      return pendingSyncCount;
    }

    const before = get().pagesData;
    const loadedPages = await loadNotebookPages(activeId).catch(() => null);
    // Another notebook was opened meanwhile: it was read after the sync
    if (get().activeNotebookId !== activeId) {
      set({ folders, notebooks, stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS, pendingSyncCount });
      return pendingSyncCount;
    }
    const nextPagesData = loadedPages ? withNewerWriting(loadedPages, before) : get().pagesData;

    const prevPageId = get().currentPageId;
    const nextPageId =
      prevPageId && activeNb.pages.some((p) => p.pageId === prevPageId)
        ? prevPageId
        : activeNb.lastOpenedPageId &&
            activeNb.pages.some((p) => p.pageId === activeNb.lastOpenedPageId)
          ? activeNb.lastOpenedPageId
          : activeNb.pages[0]?.pageId ?? null;

    const nextHistoryByPage = pruneStaleHistoryByPage(
      get().pagesData,
      nextPagesData,
      get().historyByPage,
    );

    set({
      folders,
      notebooks,
      stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
      pendingSyncCount,
      pagesData: nextPagesData,
      historyByPage: nextHistoryByPage,
      currentPageId: nextPageId,
    });
    pruneTabs(get, set);
    return pendingSyncCount;
  }

  set({
    folders,
    notebooks,
    stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
    pendingSyncCount,
  });
  pruneTabs(get, set);
  return pendingSyncCount;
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
  loadFailed: false,
  applyUpdate: null,
  toastMessage: null,
  toastAction: null,
  openTabIds: [],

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
  calendarDrawerOpen: false,
  settingsOpen: false,
  settingsTab: null,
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
  toolBeforeImage: null,
  sPenOneShotArmed: false,
  settings: DEFAULT_SETTINGS,

  googleUser: null,
  googleConnected: false,
  googleSessionExpired: false,
  syncStatus: isNavigatorOnline() ? 'idle' : 'offline',
  pendingSyncCount: 0,
  lastSyncedAt: null,
  lastSyncSummary: null,
  syncError: null,

  saveProblem: null,

  retryFailedSaves: async () => {
    const saved = await flushPendingPageSaves();
    if (saved && get().saveProblem) set({ saveProblem: null });
    return saved;
  },

  applyOtherTabChange: async ({ notebookId, pageIds }) => {
    if (!pageIds) {
      await reloadLocalDataAfterSync(get, set);
      return;
    }
    if (get().activeNotebookId !== notebookId) return;
    for (const pageId of pageIds) {
      const page = await loadStoredPage(pageId);
      if (page) await showStoredChanges(page);
    }
  },

  initApp: async () => {
    if (get().initialized || get().loading) return;
    set({ loading: true, loadFailed: false });
    try {
      for (const { changes, remove } of readUnsaved()) {
        try {
          if (changes) await saveLeftoverChanges(changes);
          remove();
        } catch {
          // Still kept for the next start
        }
      }
      const [loadedSettings, folders, notebooks, stickers, pendingSyncCount, driveRoot] =
        await Promise.all([
          // If these cannot be read, the app must not look empty or go back to default settings
          loadAppSettings(),
          listFolders(),
          listNotebooks(),
          listStickers().catch(() => DEFAULT_STICKERS),
          countSyncQueue().catch(() => 0),
          getSyncMeta<DriveRootMeta>(DRIVE_ROOT_META_KEY).catch(() => undefined),
        ]);
      // Beta: borrow the stable app's Google client ID on this device (read-only)
      let settings = loadedSettings;
      if (!getConfiguredClientId(settings.googleClientId)) {
        const borrowed = await readStableGoogleSetup().catch(() => null);
        if (borrowed?.clientId) {
          settings = { ...settings, googleClientId: borrowed.clientId };
          void saveAppSettings(settings).catch(() => undefined);
        }
      }
      const now = Date.now();
      const expiredTrashed = notebooks.filter(
        (nb) =>
          typeof nb.trashedAt === 'number' && now - nb.trashedAt >= TRASH_RETENTION_MS,
      );
      let activeOrValidNotebooks = notebooks;
      let effectivePendingCount = pendingSyncCount;
      if (expiredTrashed.length > 0) {
        const expiredIds = new Set(expiredTrashed.map((nb) => nb.id));
        for (const nb of expiredTrashed) {
          await deleteNotebook(nb.id).catch(() => undefined);
        }
        activeOrValidNotebooks = notebooks.filter((nb) => !expiredIds.has(nb.id));
        effectivePendingCount = await countSyncQueue().catch(() => pendingSyncCount);
      }

      applyThemeToDocument(settings.themeMode);
      const storedSession = loadStoredGoogleSession();
      const hasSession = Boolean(storedSession);
      const sessionValid = storedSession ? isSessionValid(storedSession) : false;
      const online = isNavigatorOnline();

      set({
        settings,
        folders,
        notebooks: activeOrValidNotebooks,
        stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
        pendingSyncCount: effectivePendingCount,
        lastSyncedAt: driveRoot?.lastSyncedAt ?? null,
        googleUser: storedSession?.user ?? null,
        googleConnected: hasSession,
        googleSessionExpired: hasSession ? !sessionValid : false,
        syncStatus: online ? 'idle' : 'offline',
        openTabIds: filterValidTabs(loadStoredTabs(), activeOrValidNotebooks),
        initialized: true,
        loading: false,
      });

      // Background storage maintenance: move legacy inline images into the asset store,
      // then drop assets no page references any more.
      setTimeout(() => {
        void migrateInlinePageImages()
          .then(() => pruneUnusedAssets())
          .catch(() => undefined);
      }, 2500);

      if (hasSession && sessionValid && online && settings.autoSyncEnabled) {
        setTimeout(() => {
          const s = get();
          if (s.googleConnected && !s.googleSessionExpired && s.settings.autoSyncEnabled) {
            void s.syncNow({ silent: true });
          }
        }, 400);
      }
    } catch (err) {
      console.error('Could not read the notebooks', err);
      set({ loading: false, loadFailed: true });
    }
  },

  showToast: (msg, action) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg, toastAction: action ?? null });
    toastTimer = setTimeout(
      () => {
        set({ toastMessage: null, toastAction: null });
        toastTimer = null;
      },
      action ? 5000 : 3200,
    );
  },

  clearToast: () => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: null, toastAction: null });
  },

  setSelectedFolderId: (folderId) => set({ selectedFolderId: folderId }),
  setLibraryFilter: (libraryFilter) => set({ libraryFilter }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),

  addFolder: async (name) => {
    const created = await createFolder(name);
    set((s) => ({ folders: [...s.folders, created] }));
    tellOtherTabs({});
    get().showToast(`폴더 "${created.name}" 생성됨`);
    scheduleAutoSync();
  },

  editFolderName: async (folderId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    await renameFolder(folderId, trimmed);
    set((s) => ({
      folders: s.folders.map((f) => (f.id === folderId ? { ...f, name: trimmed } : f)),
    }));
    tellOtherTabs({});
    scheduleAutoSync();
  },

  setFolderColor: async (folderId, color) => {
    await setFolderColor(folderId, color);
    set({ folders: await listFolders() });
    tellOtherTabs({});
    scheduleAutoSync();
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
    tellOtherTabs({});
    get().showToast('폴더를 삭제했습니다 (노트는 전체 목록으로 이동)');
    scheduleAutoSync();
  },

  createNewNotebook: async (params) => {
    const nb = await createTemplateNotebook(params);
    set((s) => ({ notebooks: [nb, ...s.notebooks] }));
    tellOtherTabs({});
    await get().openNotebook(nb.id, nb.pages[0]?.pageId);
    scheduleAutoSync();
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
        coverColor: nextCoverColor(get().notebooks),
        markPrimaryIfNone: false,
      });
      set((s) => ({ notebooks: [nb, ...s.notebooks], loading: false }));
      tellOtherTabs({});
      await get().openNotebook(nb.id, nb.pages[0]?.pageId);
      scheduleAutoSync();
      return nb;
    } catch (err) {
      set({ loading: false });
      get().showToast('PDF 파일을 불러오지 못했습니다.');
      throw err;
    }
  },

  createAndOpenSampleDiary: async (orientation = 'landscape', layout = 'weekly') => {
    set({ loading: true });
    try {
      const nb = await createSampleDiaryNotebook(get().selectedFolderId, orientation, layout);
      set((s) => ({ notebooks: [nb, ...s.notebooks], loading: false }));
      tellOtherTabs({});
      const todayKey = getTodayDateKey();
      const hasTodayPage = Boolean(nb.dateMap[todayKey]);
      const targetPageId = nb.dateMap[todayKey] ?? nb.pages[0]?.pageId;
      await get().openNotebook(nb.id, targetPageId);
      get().showToast(
        hasTodayPage
          ? '오늘 날짜 페이지로 2027 기본 다이어리를 열었습니다.'
          : '2027 기본 다이어리를 생성했습니다.',
      );
      scheduleAutoSync();
    } catch (err) {
      set({ loading: false });
      get().showToast('2027 기본 다이어리 생성 중 오류가 발생했습니다.');
      throw err;
    }
  },

  openNotebook: async (notebookId, targetPageId) => {
    if (quickMemoCleanup) await quickMemoCleanup;
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;
    if (nb.trashedAt) {
      get().showToast('휴지통의 노트는 복원 후 열 수 있습니다.');
      return;
    }

    // Keep where we were in the notebook we leave (tabs), and make sure its edits are
    // on disk before any notebook is (re)loaded from storage
    const seq = ++openNotebookSeq;
    leaveSelection();
    const leaving = get();
    stashActiveSession(leaving);
    // Tools armed for the notebook we leave don't carry over (eyedropper, a toast's 되돌리기)
    set({ eyedropperTarget: null, ...(leaving.toastAction ? { toastAction: null } : {}) });
    await flushPendingPageSaves();

    const loadedPages = await loadNotebookPages(notebookId).catch((err: unknown) => {
      console.error('Could not read a notebook', err);
      return null;
    });
    if (seq !== openNotebookSeq) return;
    if (!loadedPages) {
      get().showToast('노트를 읽지 못했습니다. 잠시 후 다시 열어 주세요.');
      return;
    }
    const pagesRecord: Record<string, PageData> = Object.fromEntries(loadedPages);
    // What could not be saved is not in the database, but must not look lost
    for (const { notebookId: id, pageId, strokes, elements, deletedIds } of newestSaves.values()) {
      if (id !== notebookId) continue;
      const row = pagesRecord[pageId];
      const mine: PageData = {
        schemaVersion: 1,
        pageId,
        notebookId,
        revision: row?.revision ?? 0,
        updatedAt: Date.now(),
        strokes,
        elements,
        deletedIds,
      };
      pagesRecord[pageId] = (row && addUnseenChanges(mine, row)) || mine;
    }
    const session = sessionStash.take(notebookId);
    const hasPage = (pid: string | null | undefined): pid is string =>
      Boolean(pid && nb.pages.some((p) => p.pageId === pid));

    const resolvedPageId = hasPage(targetPageId)
      ? targetPageId
      : hasPage(session?.currentPageId)
        ? session.currentPageId
        : hasPage(nb.lastOpenedPageId)
          ? nb.lastOpenedPageId
          : nb.pages[0]?.pageId ?? null;

    const openTabIds = addTab(get().openTabIds, notebookId, leaving.activeNotebookId);
    storeTabs(openTabIds);

    set({
      activeNotebookId: notebookId,
      currentPageId: resolvedPageId,
      pagesData: pagesRecord,
      historyByPage: session ? restorableHistory(session, pagesRecord) : {},
      zoom: session?.zoom ?? 1,
      linkReturnStack: session?.linkReturnStack.filter((pid) => hasPage(pid)) ?? [],
      openTabIds,
      searchHighlight: null,
      trackerDialog: null,
      pageDrawerOpen: false,
      calendarDrawerOpen: false,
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
    const primary = get().notebooks.find((n) => n.isPrimaryDiary && !n.trashedAt);
    if (!primary) return;
    const todayKey = getTodayDateKey();
    const mappedPageId =
      primary.dateMap[todayKey] ?? primary.lastOpenedPageId ?? primary.pages[0]?.pageId;
    await get().openNotebook(primary.id, mappedPageId);
  },

  reloadLibrary: async () => {
    const [settings, folders, notebooks, stickers] = await Promise.all([
      loadAppSettings(),
      listFolders(),
      listNotebooks(),
      listStickers(),
    ]);
    applyThemeToDocument(settings.themeMode);
    set({ settings, folders, notebooks, stickers });
    tellOtherTabs({});
    await get().refreshPendingSyncCount();
    scheduleAutoSync();
  },

  openQuickMemo: () => {
    quickMemoOpening ??= openQuickMemoPage().finally(() => {
      quickMemoOpening = null;
    });
    return quickMemoOpening;
  },

  closeEditor: () => {
    openNotebookSeq += 1; // a still-loading notebook must not reopen the editor
    leaveSelection();
    discardUnusedQuickMemoPage(get());
    stashActiveSession(get());
    set({
      eyedropperTarget: null,
      toastAction: null,
      trackerDialog: null,
      activeNotebookId: null,
      currentPageId: null,
      pagesData: {},
      historyByPage: {},
      linkReturnStack: [],
      searchHighlight: null,
      pageDrawerOpen: false,
      calendarDrawerOpen: false,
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

  closeNotebookTab: async (notebookId) => {
    const { tabs, neighbour } = removeTab(get().openTabIds, notebookId);
    storeTabs(tabs);
    set({ openTabIds: tabs });
    if (get().activeNotebookId !== notebookId) {
      sessionStash.drop(notebookId);
      return;
    }
    if (neighbour) {
      discardUnusedQuickMemoPage(get());
      await get().openNotebook(neighbour);
    } else {
      get().closeEditor();
    }
    sessionStash.drop(notebookId);
  },

  duplicateNotebook: (notebookId) =>
    queuePageJob(async () => {
      try {
        if (!(await flushPendingPageSaves())) throw new PageTransferError(UNSAVED_INK);
        const copy = await duplicateNotebook(notebookId);
        set((s) => ({ notebooks: [copy, ...s.notebooks] }));
        tellOtherTabs({});
        scheduleAutoSync();
        get().showToast(`‘${copy.title}’ 노트를 만들었습니다.`);
      } catch (err) {
        get().showToast(
          err instanceof PageTransferError
            ? err.message
            : '노트를 복제하지 못했습니다. 저장 공간을 확인해 주세요.',
        );
      }
    }),

  renameNotebook: async (notebookId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    await patchNotebook(notebookId, { title: trimmed });
  },

  trackerDialog: null,
  setTrackerDialog: (trackerDialog) => set({ trackerDialog }),

  setTrackerEntry: async (notebookId, key, value) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;
    const tracker = withEntry(getTracker(nb), key, value);
    await persistTracker(get, set, notebookId, tracker);
  },

  saveTrackerHabits: async (notebookId, habits) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;
    await persistTracker(get, set, notebookId, withHabits(getTracker(nb), habits));
  },

  setNotebookThumbnail: async (notebookId, dataUrl) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb || nb.thumbnailDataUrl === dataUrl) return;
    await patchNotebook(notebookId, { thumbnailDataUrl: dataUrl });
  },

  moveNotebookToFolder: async (notebookId, folderId) => {
    await patchNotebook(notebookId, { folderId });
  },

  toggleNotebookFavorite: async (notebookId) => {
    await patchNotebook(notebookId, (nb) => ({ favorite: !nb.favorite }));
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
    scheduleAutoSync();
  },

  trashNotebook: async (notebookId) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb || nb.trashedAt) return;
    const now = Date.now();
    const updated = await patchNotebook(notebookId, {
      trashedAt: now,
      isPrimaryDiary: false,
    });
    if (updated) {
      const closingActive = get().activeNotebookId === notebookId;
      set(() => ({
        ...(closingActive
          ? {
              activeNotebookId: null,
              currentPageId: null,
              pagesData: {},
              historyByPage: {},
              calendarDrawerOpen: false,
              pageDrawerOpen: false,
              stickerDrawerOpen: false,
              zoomWindowOpen: false,
              lassoSelection: null,
              editingTextId: null,
              selectedElementId: null,
            }
          : {}),
      }));
      pruneTabs(get, set);
      get().showToast('노트북을 휴지통으로 이동했습니다.');
    }
  },

  restoreNotebook: async (notebookId) => {
    const nb = get().notebooks.find((n) => n.id === notebookId);
    if (!nb) return;
    const folderExists =
      nb.folderId !== null && get().folders.some((f) => f.id === nb.folderId);
    const updated = await patchNotebook(notebookId, {
      trashedAt: null,
      folderId: folderExists ? nb.folderId : null,
    });
    if (updated) get().showToast('노트북을 복원했습니다.');
  },

  permanentlyDeleteNotebook: async (notebookId) => {
    for (const entry of [...newestSaves.values()]) {
      if (entry.notebookId === notebookId) await settlePageSave(entry.pageId);
    }
    await deleteNotebook(notebookId);
    tellOtherTabs({ notebookId });
    const closingActive = get().activeNotebookId === notebookId;
    set((s) => ({
      notebooks: s.notebooks.filter((n) => n.id !== notebookId),
      ...(closingActive
        ? {
            activeNotebookId: null,
            currentPageId: null,
            pagesData: {},
            historyByPage: {},
            calendarDrawerOpen: false,
            pageDrawerOpen: false,
            stickerDrawerOpen: false,
            zoomWindowOpen: false,
            lassoSelection: null,
            editingTextId: null,
            selectedElementId: null,
          }
        : {}),
    }));
    pruneTabs(get, set);
    get().showToast('노트북을 영구 삭제했습니다.');
    scheduleAutoSync();
  },

  emptyTrash: async () => {
    const trashed = get().notebooks.filter((n) => Boolean(n.trashedAt));
    if (trashed.length === 0) return;
    const trashedIds = new Set(trashed.map((n) => n.id));
    for (const nb of trashed) {
      await deleteNotebook(nb.id);
    }
    tellOtherTabs({});
    const closingActive =
      get().activeNotebookId !== null &&
      trashedIds.has(get().activeNotebookId as string);
    set((s) => ({
      notebooks: s.notebooks.filter((n) => !trashedIds.has(n.id)),
      ...(closingActive
        ? {
            activeNotebookId: null,
            currentPageId: null,
            pagesData: {},
            historyByPage: {},
            calendarDrawerOpen: false,
            pageDrawerOpen: false,
            stickerDrawerOpen: false,
            zoomWindowOpen: false,
            lassoSelection: null,
            editingTextId: null,
            selectedElementId: null,
          }
        : {}),
    }));
    pruneTabs(get, set);
    get().showToast(`휴지통을 비웠습니다 (${trashed.length}개 영구 삭제)`);
    scheduleAutoSync();
  },

  removeNotebook: async (notebookId) => {
    await get().permanentlyDeleteNotebook(notebookId);
  },

  updateNotebookTags: async (notebookId, tags) => {
    await patchNotebook(notebookId, { tags });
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
      void updateNotebookMeta(activeId, { lastOpenedPageId: pageId }).then(() => {
        scheduleAutoSync(5000);
      });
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
    await patchNotebook(activeId, { viewMode });
  },

  setZoom: (zoom) => {
    set({ zoom: clampZoom(zoom) });
  },

  setReadOnlyMode: (readOnlyMode) =>
    set((s) => ({
      readOnlyMode,
      lassoSelection: null,
      editingTextId: null,
      selectedElementId: null,
      sPenOneShotArmed: readOnlyMode ? false : s.sPenOneShotArmed,
      eyedropperTarget: readOnlyMode ? null : s.eyedropperTarget,
    })),

  setPageDrawerOpen: (pageDrawerOpen) =>
    set((s) => ({
      pageDrawerOpen,
      stickerDrawerOpen: pageDrawerOpen ? false : s.stickerDrawerOpen,
      calendarDrawerOpen: pageDrawerOpen ? false : s.calendarDrawerOpen,
    })),

  setCalendarDrawerOpen: (calendarDrawerOpen) =>
    set((s) => ({
      calendarDrawerOpen,
      pageDrawerOpen: calendarDrawerOpen ? false : s.pageDrawerOpen,
      stickerDrawerOpen: calendarDrawerOpen ? false : s.stickerDrawerOpen,
    })),

  setSettingsOpen: (settingsOpen) =>
    set(settingsOpen ? { settingsOpen } : { settingsOpen, settingsTab: null }),
  openSettingsTab: (settingsTab) => set({ settingsOpen: true, settingsTab }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),

  setStickerDrawerOpen: (stickerDrawerOpen) =>
    set((s) => ({
      stickerDrawerOpen,
      pageDrawerOpen: stickerDrawerOpen ? false : s.pageDrawerOpen,
      calendarDrawerOpen: stickerDrawerOpen ? false : s.calendarDrawerOpen,
    })),

  setZoomWindowOpen: (zoomWindowOpen) => set({ zoomWindowOpen }),
  setZoomBox: (zoomBox) => set({ zoomBox }),

  togglePageBookmark: async (pageId) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;
    await patchNotebook(activeId, (nb) => ({
      pages: nb.pages.map((p) => (p.pageId === pageId ? { ...p, bookmarked: !p.bookmarked } : p)),
    }));
  },

  mapPageToTodayDate: async (pageId) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;
    const todayKey = getTodayDateKey();
    const updated = await patchNotebook(activeId, (nb) => ({
      dateMap: { ...nb.dateMap, [todayKey]: pageId },
    }));
    if (updated) get().showToast(`오늘(${todayKey}) 바로가기 페이지로 지정했습니다.`);
  },

  mergeDateMap: async (notebookId, entries) => {
    await patchNotebook(notebookId, (nb) => ({ dateMap: { ...nb.dateMap, ...entries } }));
  },

  insertTemplatePage: async (template, afterPageId) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;
    const targetId = afterPageId ?? get().currentPageId;
    let insertedId = '';
    const updated = await patchNotebook(
      activeId,
      (nb) => {
        const idx = nb.pages.findIndex((p) => p.pageId === targetId);
        const afterIdx = idx >= 0 ? idx : nb.pages.length - 1;
        const { pages, inserted } = insertTemplatePageAfter(nb.pages, afterIdx, template);
        insertedId = inserted.pageId;
        return { pages, lastOpenedPageId: insertedId };
      },
      () => ({ currentPageId: insertedId }),
    );
    if (updated) get().showToast('새 속지 페이지를 추가했습니다.');
  },

  duplicatePage: async (pageId) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    if (!nb) return;
    const srcIdx = nb.pages.findIndex((p) => p.pageId === pageId);
    const { duplicated } = duplicatePageRef(nb.pages, srcIdx);
    if (!duplicated) return;

    const srcData = get().pagesData[pageId];
    const clonedStrokes = (srcData?.strokes ?? []).map((st) => ({ ...st, id: createId('stk') }));
    const clonedElements = (srcData?.elements ?? []).map((el) => ({ ...el, id: createId('el') }));
    const savedPage = await savePageData(nb.id, duplicated.pageId, clonedStrokes, clonedElements);
    const updated = await patchNotebook(
      nb.id,
      (cur) => {
        const pages = cur.pages.slice();
        const idx = pages.findIndex((p) => p.pageId === pageId);
        pages.splice(idx < 0 ? pages.length : idx + 1, 0, duplicated);
        return { pages };
      },
      (s) => ({
        // savePageData returns the stored (image-dehydrated) page; keep in-memory images
        pagesData: {
          ...s.pagesData,
          [duplicated.pageId]: { ...savedPage, strokes: clonedStrokes, elements: clonedElements },
        },
        currentPageId: duplicated.pageId,
      }),
    );
    if (updated) get().showToast('페이지를 복제했습니다.');
  },

  rotatePage: async (pageId) => {
    const activeId = get().activeNotebookId;
    if (!activeId) return;
    await patchNotebook(activeId, (nb) => ({
      pages: nb.pages.map((p) =>
        p.pageId === pageId ? { ...p, rotation: rotateClockwise(p.rotation) } : p,
      ),
    }));
  },

  movePageOrder: async (fromIndex, toIndex) => {
    const nb = get().notebooks.find((n) => n.id === get().activeNotebookId);
    const movedId = nb?.pages[fromIndex]?.pageId;
    if (!nb || !movedId) return;
    await patchNotebook(nb.id, (cur) => {
      const from = cur.pages.findIndex((p) => p.pageId === movedId);
      return { pages: from < 0 ? cur.pages : reorderPages(cur.pages, from, toIndex) };
    });
  },

  deletePage: (pageId) => get().deletePages([pageId]),

  deletePages: (pageIds) => queuePageJob(() => deletePagesNow(pageIds)),

  transferSelectedPages: ({ targetId, pageIds, position, mode }) =>
    queuePageJob(async () => {
      const sourceId = get().activeNotebookId;
      if (!sourceId) return false;
      const saveInk = async () => {
        if (!(await flushPendingPageSaves())) throw new PageTransferError(UNSAVED_INK);
      };
      try {
        await saveInk();
        const { undo } = await transferPages({ sourceId, targetId, pageIds, position, mode, saveInk });
        const history = get().historyByPage;
        const notebookIds = [...new Set([sourceId, targetId])];
        if (mode === 'move' && sourceId !== targetId) await Promise.all(pageIds.map(settlePageSave));
        await showStoredPages(notebookIds);
        const title = get().notebooks.find((n) => n.id === targetId)?.title ?? '';
        if (mode === 'copy') {
          get().showToast(`${pageIds.length}쪽을 ‘${title}’ 노트에 복사했습니다.`);
        } else {
          get().showToast(
            sourceId === targetId ? `${pageIds.length}쪽의 순서를 바꿨습니다.` : `${pageIds.length}쪽을 ‘${title}’ 노트로 옮겼습니다.`,
            { label: '되돌리기', run: () => undoPageJob(undo, notebookIds, pageIds, history) },
          );
        }
        return true;
      } catch (err) {
        get().showToast(
          err instanceof PageTransferError
            ? err.message
            : `페이지를 ${mode === 'copy' ? '복사하지' : '옮기지'} 못했습니다. 저장 공간을 확인해 주세요.`,
        );
        return false;
      }
    }),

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

    const now = Date.now();
    // Per-item updatedAt + deletion records → safe merges of concurrent offline edits
    const stamped = stampPageChanges(prevPageData, nextStrokes, nextElements, now);
    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: now,
      strokes: stamped.strokes,
      elements: stamped.elements,
      deletedIds: stamped.deletedIds,
    };

    set((s) => ({
      currentPageId: pageId,
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHistory },
    }));

    schedulePageSave(activeId, pageId, stamped.strokes, stamped.elements, stamped.deletedIds);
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

  reorderPageElement: (pageId, elementId, action) => {
    const prev = get().pagesData[pageId];
    const strokes = prev?.strokes ?? [];
    const elements = prev?.elements ?? [];
    const next = moveElementInStack(elements, elementId, action);
    if (next === elements) return;
    get().applyPageSnapshot(pageId, strokes, next, true);
  },

  setPageElementBelowInk: (pageId, elementId, belowInk) => {
    const prev = get().pagesData[pageId];
    const strokes = prev?.strokes ?? [];
    const elements = prev?.elements ?? [];
    const target = elements.find((el) => el.id === elementId);
    if (!target || (target.belowInk === true) === belowInk) return;
    get().applyPageSnapshot(pageId, strokes, setElementBelowInk(elements, elementId, belowInk), true);
  },

  setElementsLocked: (pageId, ids, locked) => {
    const prev = get().pagesData[pageId];
    if (!prev) return;
    const elements = prev.elements ?? [];
    let next = elements.map((el) => (ids.includes(el.id) ? withLock(el, locked) : el));
    if (next.every((el, i) => el === elements[i])) return;
    if (locked) {
      // Writing on a locked object must show, so it goes under the ink; tape is there to cover
      const under = next.filter((el) => ids.includes(el.id) && isLocked(el) && el.kind !== 'tape' && !el.belowInk);
      next = setElementsBelowInk(next, new Set(under.map((el) => el.id)), true);
    }
    get().applyPageSnapshot(pageId, prev.strokes, next, true);
    const editing = get().editingTextId;
    if (locked && editing && ids.includes(editing)) set({ editingTextId: null });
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

    const now = Date.now();
    const stamped = stampPageChanges(
      prevPageData,
      previousSnapshot.strokes,
      previousSnapshot.elements,
      now,
    );
    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: now,
      strokes: stamped.strokes,
      elements: stamped.elements,
      deletedIds: stamped.deletedIds,
    };

    set((s) => ({
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHist },
      lassoSelection: null,
    }));

    schedulePageSave(activeId, pageId, stamped.strokes, stamped.elements, stamped.deletedIds);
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

    const now = Date.now();
    const stamped = stampPageChanges(prevPageData, nextSnapshot.strokes, nextSnapshot.elements, now);
    const nextPageData: PageData = {
      schemaVersion: 1,
      pageId,
      notebookId: activeId,
      revision: (prevPageData?.revision ?? 0) + 1,
      updatedAt: now,
      strokes: stamped.strokes,
      elements: stamped.elements,
      deletedIds: stamped.deletedIds,
    };

    set((s) => ({
      pagesData: { ...s.pagesData, [pageId]: nextPageData },
      historyByPage: { ...s.historyByPage, [pageId]: nextHist },
      lassoSelection: null,
    }));

    schedulePageSave(activeId, pageId, stamped.strokes, stamped.elements, stamped.deletedIds);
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
      ...withLock(el, false),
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
    await get().addCustomStickers([item]);
    get().showToast(`스티커 "${item.name}"을(를) 스티커북에 저장했습니다.`);
  },

  addCustomStickers: async (items) => {
    await addStickers(items);
    set({ stickers: await listStickers() });
    scheduleAutoSync();
  },

  moveStickersToCategory: async (ids, category) => {
    await setStickerCategory(ids, category);
    set({ stickers: await listStickers() });
    scheduleAutoSync();
  },

  removeCustomStickers: async (ids) => {
    await deleteStickers(ids);
    set({ stickers: await listStickers() });
    scheduleAutoSync();
  },

  placeStickerOnPage: (pageId, sticker, pos) => {
    const activeNbId = get().activeNotebookId;
    const nb = get().notebooks.find((n) => n.id === activeNbId);
    const pageRef = nb?.pages.find((p) => p.pageId === pageId);
    const dims = pageRef
      ? getEffectivePageDimensionsPt(pageRef)
      : { widthPt: 595.28, heightPt: 841.89 };
    const pageAspect = dims.widthPt / Math.max(1, dims.heightPt);
    const aspect = sticker.aspectRatio > 0 ? sticker.aspectRatio : 1;
    const { w, h } = computeFittedNormalizedBox({
      contentAspect: aspect,
      pageAspect,
      targetW: 0.16,
      maxW: 0.28,
      maxH: 0.34,
      minW: 0.05,
      minH: 0.05,
    });
    const x = pos ? Math.max(0, Math.min(1 - w, pos.x - w / 2)) : (1 - w) / 2;
    const y = pos ? Math.max(0, Math.min(1 - h, pos.y - h / 2)) : (1 - h) / 2;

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
      toolBeforeImage:
        activeTool === 'image'
          ? s.activeTool === 'image'
            ? s.toolBeforeImage
            : s.activeTool
          : null,
      readOnlyMode: false,
      sPenOneShotArmed: false,
      lassoSelection: activeTool === 'lasso' ? s.lassoSelection : null,
      editingTextId: activeTool === 'text' ? s.editingTextId : null,
    })),

  restoreToolAfterImageInsert: () => {
    const s = get();
    if (s.activeTool !== 'image') return;
    const prev = s.toolBeforeImage;
    const target: ActiveTool = prev && prev !== 'image' ? prev : s.lastPenTool || 'fountain';
    s.setActiveTool(target);
  },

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
  setScribbleEraseEnabled: (scribbleEraseEnabled) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, scribbleEraseEnabled }));
  },
  setShowDiaryEvents: (showDiaryEvents) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, showDiaryEvents }));
  },

  setSPenButtonAction: (sPenButtonAction) => {
    set({ sPenOneShotArmed: false });
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, sPenButtonAction }));
  },

  setImageQualityPreset: (imageQualityPreset) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, imageQualityPreset }));
  },

  recompressExistingImages: async (preset, onProgress) => {
    await flushPendingPageSaves();
    const report = await recompressStoredImages({
      preset,
      includeStickers: true,
      onProgress,
    });
    if (report.optimizedCount > 0) {
      const [notebooks, stickers] = await Promise.all([
        listNotebooks().catch(() => get().notebooks),
        listStickers().catch(() => get().stickers),
      ]);
      const activeId = get().activeNotebookId;
      if (activeId) {
        const before = get().pagesData;
        const loadedPages = await loadNotebookPages(activeId).catch(() => null);
        if (loadedPages && get().activeNotebookId === activeId) {
          const nextPagesData = withNewerWriting(loadedPages, before);
          const nextHistoryByPage = pruneStaleHistoryByPage(
            get().pagesData,
            nextPagesData,
            get().historyByPage,
          );
          set({
            notebooks,
            stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
            pagesData: nextPagesData,
            historyByPage: nextHistoryByPage,
          });
        } else {
          set({
            notebooks,
            stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
          });
        }
      } else {
        set({
          notebooks,
          stickers: stickers.length > 0 ? stickers : DEFAULT_STICKERS,
        });
      }
      scheduleAutoSync();
    }
    await get().refreshPendingSyncCount();
    return report;
  },

  pruneOrphanAssetsNow: async () => {
    await flushPendingPageSaves();
    return pruneUnusedAssets(0);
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

  setLibrarySort: (librarySort) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, librarySort }));
  },

  setPageFitMode: (pageFitMode) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, pageFitMode }));
  },

  pushRecentColor: (color) => {
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      recentColors: pushRecentColorToList(prev.recentColors ?? [], color),
    }));
  },

  searchHighlight: null,
  setSearchHighlight: (hit) =>
    set({ searchHighlight: hit ? { ...hit, key: Date.now() + Math.random() } : null }),
  eyedropperTarget: null,
  setEyedropperTarget: (eyedropperTarget) => set({ eyedropperTarget }),
  applyEyedropperColor: (color) => {
    const target = get().eyedropperTarget;
    set({ eyedropperTarget: null });
    if (!target) return;
    get().updatePenConfig(target, { color });
    get().pushRecentColor(color);
    if (get().activeTool !== target) get().setActiveTool(target);
    get().showToast(`스포이드: ${color.toUpperCase()} 색을 ${PEN_KIND_LABELS[target]}에 적용했습니다.`);
  },

  setToolbarLayout: (layout) => {
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      toolbarLayout: normalizeToolbarLayout(layout),
    }));
  },

  setGoogleClientId: (clientId) => {
    updateSettingsAndPersist(get, set, (prev) => ({
      ...prev,
      googleClientId: clientId.trim(),
    }));
  },

  setAutoSyncEnabled: (autoSyncEnabled) => {
    updateSettingsAndPersist(get, set, (prev) => ({ ...prev, autoSyncEnabled }));
    if (autoSyncEnabled) {
      if (get().pendingSyncCount > 0) {
        scheduleAutoSync(400);
      }
    } else {
      clearAutoSyncTimer();
    }
  },

  refreshPendingSyncCount: async () => {
    const count = await countSyncQueue().catch(() => 0);
    set({ pendingSyncCount: count });
    return count;
  },

  handleOnlineStatusChange: () => {
    const online = isNavigatorOnline();
    const st = get();
    if (!online) {
      clearAutoSyncTimer();
      if (st.syncStatus !== 'syncing') {
        set({ syncStatus: 'offline' });
      }
      return;
    }
    if (st.syncStatus === 'offline') {
      set({ syncStatus: 'idle' });
    }
    if (st.googleConnected && !st.googleSessionExpired && st.settings.autoSyncEnabled) {
      scheduleAutoSync(600);
    }
  },

  getValidGoogleToken: (opts) => ensureValidAccessToken(get, set, opts),

  connectGoogleAccount: async () => {
    const clientId = getConfiguredClientId(get().settings.googleClientId);
    if (!clientId) {
      const msg = 'Google OAuth 클라이언트 ID를 먼저 입력해 주세요.';
      set({ syncError: msg });
      get().showToast(msg);
      return false;
    }
    if (!isNavigatorOnline()) {
      const msg = '오프라인 상태입니다. 인터넷 연결 후 로그인해 주세요.';
      set({ syncError: msg, syncStatus: 'offline' });
      get().showToast(msg);
      return false;
    }
    try {
      const stored = loadStoredGoogleSession();
      const tokenRes = await requestGoogleAccessToken(clientId, {
        prompt: 'select_account',
        loginHint: stored?.user.email ?? readStableGoogleEmail(),
      });
      const profile = await fetchGoogleUserProfile(tokenRes.accessToken).catch(() => null);
      handleGoogleSignIn(stored?.user.email, profile?.email);
      const user = profile ?? stored?.user ?? { email: 'google-user' };
      saveGoogleSession({
        accessToken: tokenRes.accessToken,
        expiresAt: tokenRes.expiresAt,
        user,
        clientId,
        scope: tokenRes.scope,
      });
      set({
        googleUser: user,
        googleConnected: true,
        googleSessionExpired: false,
        syncError: null,
      });
      get().showToast('Google 계정이 연결되었습니다. 동기화를 시작합니다.');
      await get().syncNow();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google 로그인에 실패했습니다.';
      set({ syncError: msg });
      get().showToast(msg);
      return false;
    }
  },

  handleGoogleSessionChange: () => {
    const stored = loadStoredGoogleSession();
    if (!stored) clearAutoSyncTimer();
    if (stored?.user.email !== get().googleUser?.email) clearCachedCalendarEvents();
    set({
      googleUser: stored?.user ?? null,
      googleConnected: Boolean(stored),
      googleSessionExpired: stored ? !isSessionValid(stored) : false,
    });
  },

  disconnectGoogleAccount: async (opts) => {
    clearAutoSyncTimer();
    const stored = loadStoredGoogleSession();
    clearGoogleSession();
    clearCachedCalendarEvents();
    // Before waiting for Google: nothing may ask for this account's data meanwhile
    set({
      googleUser: null,
      googleConnected: false,
      googleSessionExpired: false,
      syncStatus: isNavigatorOnline() ? 'idle' : 'offline',
      syncError: null,
      lastSyncSummary: null,
    });
    if (opts?.revoke && stored?.accessToken && isNavigatorOnline()) {
      await revokeGoogleToken(stored.accessToken).catch(() => undefined);
    }
    await get().refreshPendingSyncCount();
    get().showToast('Google 계정 연결을 해제했습니다.');
  },

  syncNow: async (opts) => {
    clearAutoSyncTimer();
    if (!isNavigatorOnline()) {
      set({ syncStatus: 'offline' });
      if (!opts?.silent) {
        get().showToast('오프라인 상태입니다. 온라인 연결 시 자동 동기화됩니다.');
      }
      return false;
    }
    if (!get().googleConnected) {
      if (!opts?.silent) {
        get().showToast('먼저 Google 계정을 연결해 주세요.');
      }
      return false;
    }

    set({ syncStatus: 'syncing', syncError: null });
    try {
      await flushPendingPageSaves();
      const accessToken = await ensureValidAccessToken(get, set, {
        interactive: false,
        throwIfUnreachable: true,
      });
      if (!accessToken) {
        const msg = 'Google 로그인 세션이 만료되었습니다. 설정에서 다시 연결해 주세요.';
        set({
          syncStatus: 'error',
          googleSessionExpired: true,
          syncError: msg,
        });
        if (!opts?.silent) {
          get().showToast(msg);
        }
        return false;
      }

      const result = await runIncrementalSync(accessToken);
      const pendingSyncCount = await reloadLocalDataAfterSync(get, set);
      const lastSyncSummary = formatSyncSummary(result);
      failedSyncs = 0;
      if (result.downloadedCount + result.mergedConflicts + result.deletedCount > 0) tellOtherTabs({});

      set({
        syncStatus: 'idle',
        lastSyncedAt: result.lastSyncedAt,
        lastSyncSummary,
        pendingSyncCount,
        googleSessionExpired: false,
        syncError: null,
      });
      if (!opts?.silent) {
        get().showToast(`동기화 완료 (${lastSyncSummary})`);
      }
      return true;
    } catch (err) {
      const pendingSyncCount = await countSyncQueue().catch(() => get().pendingSyncCount);
      if (isAuthStatusError(err)) {
        const stored = loadStoredGoogleSession();
        if (stored) {
          saveGoogleSession({ ...stored, expiresAt: 0 });
        }
        const msg = 'Google 인증이 만료되었습니다. 다시 연결해 주세요.';
        set({
          syncStatus: 'error',
          googleSessionExpired: true,
          pendingSyncCount,
          syncError: msg,
        });
        if (!opts?.silent) {
          get().showToast(msg);
        }
        return false;
      }
      if (!isNavigatorOnline()) {
        set({ syncStatus: 'offline', pendingSyncCount, syncError: null });
        if (!opts?.silent) {
          get().showToast('오프라인으로 전환되어 동기화가 대기 중입니다.');
        }
        return false;
      }
      const msg = err instanceof Error ? err.message : '동기화 중 오류가 발생했습니다.';
      const willRetry = get().settings.autoSyncEnabled;
      set({
        syncStatus: 'error',
        pendingSyncCount,
        syncError: willRetry ? `${msg} 잠시 후 자동으로 다시 시도합니다.` : msg,
      });
      if (willRetry) {
        scheduleAutoSync(SYNC_RETRY_MS[Math.min(failedSyncs, SYNC_RETRY_MS.length - 1)]);
        failedSyncs += 1;
      }
      if (!opts?.silent) {
        get().showToast(msg);
      }
      return false;
    }
  },
}));

/** Before a notebook is left: its selected text box, if empty, goes while the page is still loaded */
function leaveSelection(): void {
  useAppStore.setState({ selectedElementId: null, editingTextId: null });
}

const isEmptyTextBox = (el: PageElement): boolean =>
  el.kind === 'text' &&
  el.mode === 'text' &&
  !el.text.trim() &&
  !el.linkPageId &&
  // An empty box with a colour is used as a coloured area
  (!el.backgroundColor || el.backgroundColor === 'transparent');

/** A text box nothing was written in does not stay on the page once it is no longer selected */
function removeEmptyTextBox(elementId: string): void {
  const { pagesData, historyByPage, currentPageId, applyPageSnapshot } = useAppStore.getState();
  const page = Object.values(pagesData).find((pg) => pg.elements?.some((el) => el.id === elementId));
  const box = page?.elements?.find((el) => el.id === elementId);
  if (!page || !box || !isEmptyTextBox(box)) return;
  applyPageSnapshot(
    page.pageId,
    page.strokes,
    (page.elements ?? []).filter((el) => el.id !== elementId),
    false,
  );
  // Adding it was the last step: then there is nothing left to undo
  const history = historyByPage[page.pageId];
  const last = history?.past.at(-1);
  const justAdded = last && !last.elements.some((el) => el.id === elementId);
  useAppStore.setState((s) => ({
    currentPageId,
    ...(justAdded
      ? { historyByPage: { ...s.historyByPage, [page.pageId]: { ...history, past: history.past.slice(0, -1) } } }
      : {}),
  }));
}

useAppStore.subscribe((s, prev) => {
  if (s.editingTextId === prev.editingTextId && s.selectedElementId === prev.selectedElementId) return;
  for (const id of new Set([prev.editingTextId, prev.selectedElementId])) {
    if (id && id !== s.editingTextId && id !== s.selectedElementId) removeEmptyTextBox(id);
  }
});
