export const SYNCOTE_SCHEMA_VERSION = 1;

export type ViewMode = 'vertical' | 'single' | 'spread';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ToolbarDock = 'top' | 'left' | 'right';
export type PaperTemplate = 'blank' | 'lined' | 'grid' | 'dot' | 'cornell';
export type PenKind = 'fountain' | 'ballpoint' | 'brush' | 'highlighter';
export type EraserMode = 'stroke' | 'partial';
export type ActiveTool =
  | PenKind
  | 'eraser'
  | 'hand'
  | 'lasso'
  | 'text'
  | 'image'
  | 'sticker'
  | 'tape';

export type TextFontFamily = 'sans' | 'serif' | 'mono';
export type TextAlign = 'left' | 'center' | 'right';
export type TapePattern = 'solid' | 'stripe' | 'dot' | 'study';
export type SPenButtonAction = 'off' | 'toggle' | 'one-shot' | 'contact-erase';
export type ImageQualityPreset = 'saving' | 'standard' | 'high';

export interface Folder {
  id: string;
  name: string;
  /** Icon colour (hex); missing = default */
  color?: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PageRef {
  pageId: string;
  sourceType: 'pdf' | 'template';
  /** 1-based page number in source.pdf, or in the PDF piece if `pdfAssetId` is set */
  pdfPageNumber?: number;
  /** Asset id of the PDF piece holding this page's background (see pdfPieces.ts) */
  pdfAssetId?: string;
  template?: PaperTemplate;
  paperColor?: string;
  widthPt: number;
  heightPt: number;
  rotation: 0 | 90 | 180 | 270;
  bookmarked?: boolean;
  /** When this entry (bookmark, rotation, restore) last changed; see NotebookChangedAt */
  changedAt?: number;
}

/**
 * When each notebook field last changed (ms). `updatedAt` moves on any activity (even turning a
 * page), so these decide which device's title, tags, page order… wins in a sync merge.
 */
export interface NotebookChangedAt {
  title?: number;
  folderId?: number;
  tags?: number;
  favorite?: number;
  isPrimaryDiary?: number;
  coverColor?: number;
  viewMode?: number;
  trashedAt?: number;
  thumbnailDataUrl?: number;
  dateMap?: number;
  /** Page order / set of pages */
  pages?: number;
}

export interface NotebookMeta {
  schemaVersion: number;
  id: string;
  title: string;
  folderId: string | null;
  tags: string[];
  favorite: boolean;
  isPrimaryDiary: boolean;
  coverColor: string;
  thumbnailDataUrl?: string;
  viewMode: ViewMode;
  hasSourcePdf: boolean;
  pages: PageRef[];
  /** YYYY-MM-DD -> pageId mapping for one-tap diary entry */
  dateMap: Record<string, string>;
  lastOpenedPageId?: string;
  trashedAt?: number | null;
  /** Habit & mood tracker of this notebook (diary) */
  tracker?: NotebookTracker;
  /** Made from the built-in default diary: its tracker blocks are worked out per page, not stored */
  diaryTemplate?: DiaryTemplate;
  createdAt: number;
  updatedAt: number;
  changedAt?: NotebookChangedAt;
  /** Notebook that collects the pages of 빠른 메모 */
  isQuickMemo?: boolean;
}

/** 1 (worst) … 5 (best) */
export type MoodLevel = 1 | 2 | 3 | 4 | 5;

export interface TrackerHabit {
  id: string;
  name: string;
  color: string;
  order: number;
  /** Hidden from blocks but its history is kept */
  archived?: boolean;
  updatedAt: number;
}

/** One tracker cell: habits use 1 (done) / 0 (not done), mood uses 1–5 or 0 (cleared) */
export interface TrackerEntry {
  v: number;
  /** When it was set (ms) — the newer value wins when two devices merge */
  t: number;
}

export interface NotebookTracker {
  habits: TrackerHabit[];
  /** `YYYY-MM-DD|h:<habitId>` or `YYYY-MM-DD|mood` → entry */
  entries: Record<string, TrackerEntry>;
  /** Custom mood colours (index 0 = level 1); `t` = when changed */
  moodColors?: { colors: string[]; t: number };
}

export interface StrokePoint {
  x: number; // normalized [0..1] relative to page width
  y: number; // normalized [0..1] relative to page height
  p: number; // pressure [0..1]
  t: number; // timestamp offset in ms
}

export interface Stroke {
  id: string;
  tool: PenKind;
  color: string;
  /** Size relative to a 1000px reference page width */
  size: number;
  opacity: number;
  straightLine?: boolean;
  points: StrokePoint[];
  /** Normalized [minX, minY, maxX, maxY] bounding box */
  bbox: [number, number, number, number];
  updatedAt?: number;
}

export interface TextChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

/**
 * Shared layering/appearance options for every page element.
 * - belowInk: true → rendered between the page background and the handwriting layer,
 *   so pen strokes are drawn on top of it. Missing/false → rendered above handwriting.
 * - opacity: 0.1..1 (missing → 1). Applied to every element kind (text: background + text).
 * Array order inside each layer is the z-order (later = closer to the front).
 */
export interface ElementLayerOptions {
  belowInk?: boolean;
  opacity?: number;
  /** Page (pageId in the same notebook) this element jumps to; shown with a 🔗 badge */
  linkPageId?: string;
  /** Fixed in place (see engine/elementLock.ts) */
  locked?: boolean;
}

export interface TextElement extends ElementLayerOptions {
  id: string;
  kind: 'text';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  mode: 'text' | 'checklist';
  text: string;
  checklist: TextChecklistItem[];
  fontFamily: TextFontFamily;
  /** Font size relative to a 1000px reference page width */
  fontSize: number;
  color: string;
  backgroundColor: string;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
  updatedAt?: number;
}

export interface ImageElement extends ElementLayerOptions {
  id: string;
  kind: 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  /** Image bytes in memory. Empty in persisted/synced pages that reference `assetId`. */
  dataUrl: string;
  /** Content-addressed image asset (see db/pageAssets.ts) */
  assetId?: string;
  updatedAt?: number;
}

export interface StickerElement extends ElementLayerOptions {
  id: string;
  kind: 'sticker';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  stickerKind: 'image' | 'strokes';
  dataUrl?: string;
  /** Content-addressed image asset for image stickers (see db/pageAssets.ts) */
  assetId?: string;
  strokes?: Stroke[];
  updatedAt?: number;
}

export interface MaskingTapeElement extends ElementLayerOptions {
  id: string;
  kind: 'tape';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  color: string;
  pattern: TapePattern;
  revealed: boolean;
  updatedAt?: number;
}

/** Invisible tappable area that jumps to another page (made from a lasso selection) */
export interface LinkAreaElement extends ElementLayerOptions {
  id: string;
  kind: 'link';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  linkPageId: string;
  updatedAt?: number;
}

/** Habit / mood block on a page; its data lives in the notebook's tracker */
export interface DiaryTemplate {
  kind: 'sample-diary';
  year: number;
  orientation: 'landscape' | 'portrait';
  layout: 'weekly' | 'daily';
}

export interface TrackerElement extends ElementLayerOptions {
  id: string;
  kind: 'tracker';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  trackerType: 'today' | 'habit-week' | 'habit-month' | 'mood-month';
  /** Fixed day for a 'today' block (any day of the week for 'habit-week'); otherwise the diary date mapped to the page */
  dateKey?: string;
  /** Fixed month (YYYY-MM) for month blocks; otherwise the page's mapped date's month */
  month?: string;
  updatedAt?: number;
}

export type PageElement =
  | TrackerElement
  | TextElement
  | ImageElement
  | StickerElement
  | MaskingTapeElement
  | LinkAreaElement;

export interface StickerItem {
  id: string;
  name: string;
  category: string;
  kind: 'image' | 'strokes';
  dataUrl?: string;
  strokes?: Stroke[];
  aspectRatio: number;
  createdAt: number;
  /** Last change (category); missing = unchanged since createdAt */
  updatedAt?: number;
}

export interface PageData {
  schemaVersion: number;
  pageId: string;
  notebookId: string;
  revision: number;
  updatedAt: number;
  strokes: Stroke[];
  elements?: PageElement[];
  /**
   * Deletion records for strokes/elements removed on this page: id → deletedAt (ms).
   * Used by the sync merge so items erased on one device do not come back from another
   * device's offline copy. An item survives only if its updatedAt is newer than its record.
   */
  deletedIds?: Record<string, number>;
}

export interface PenPresetConfig {
  color: string;
  size: number;
  opacity: number;
}

export interface PenFavorite {
  id: string;
  label: string;
  tool: PenKind;
  color: string;
  size: number;
  opacity: number;
  straightLine?: boolean;
}

export interface TextDefaultsConfig {
  fontFamily: TextFontFamily;
  fontSize: number;
  color: string;
  backgroundColor: string;
}

/** How a page is sized at 100%: whole page visible, or fill the width */
export type PageFitMode = 'page' | 'width';

export type ToolbarItemId =
  | 'undoRedo'
  | 'pens'
  | 'eraser'
  | 'lasso'
  | 'hand'
  | 'text'
  | 'image'
  | 'sticker'
  | 'tape'
  | 'tracker'
  | 'paste'
  | 'favorites'
  | 'viewMode'
  | 'readOnly'
  | 'zoomWindow'
  | 'nightPdf'
  | 'theme'
  | 'dock'
  | 'pageDrawer'
  | 'calendar'
  | 'sync'
  | 'export'
  | 'palmRejection'
  | 'settings';

export interface ToolbarLayoutEntry {
  id: ToolbarItemId;
  onBar: boolean;
}

export type LibrarySort = 'recent' | 'title' | 'created';

export interface AppSettings {
  librarySort: LibrarySort;
  themeMode: ThemeMode;
  toolbarDock: ToolbarDock;
  palmRejection: boolean;
  pdfNightMode: boolean;
  eraserMode: EraserMode;
  eraserSize: number;
  highlighterOnlyEraser: boolean;
  straightLineHighlighter: boolean;
  shapeSnapEnabled: boolean;
  /** A quick zigzag over handwriting erases it instead of adding ink */
  scribbleEraseEnabled: boolean;
  /** Google Calendar events on the pages of the default diary (display only) */
  showDiaryEvents: boolean;
  sPenButtonAction: SPenButtonAction;
  zoomWindowScale: number;
  tapeColor: string;
  tapePattern: TapePattern;
  textDefaults: TextDefaultsConfig;
  penConfigs: Record<PenKind, PenPresetConfig>;
  penFavorites: PenFavorite[];
  imageQualityPreset: ImageQualityPreset;
  googleClientId: string;
  autoSyncEnabled: boolean;
  pageFitMode: PageFitMode;
  /** Bar order and placement of editor toolbar items */
  toolbarLayout: ToolbarLayoutEntry[];
  /** Colours picked with the custom picker or eyedropper, newest first */
  recentColors: string[];
}

export interface LassoSelection {
  pageId: string;
  strokeIds: string[];
  elementIds: string[];
  bbox: [number, number, number, number];
}

export interface ClipboardPayload {
  strokes: Stroke[];
  elements: PageElement[];
}

export interface PdfLinkAnnotation {
  id: string;
  /** Normalized [0..1] rectangle in rendered (post-rotation) page coordinates */
  x: number;
  y: number;
  w: number;
  h: number;
  targetPdfPageNumber?: number;
  /** User-made link to a page of this notebook */
  targetPageId?: string;
  url?: string;
}

export interface PdfOutlineItem {
  id: string;
  title: string;
  targetPdfPageNumber: number;
  level: number;
}

export interface PdfInspectResult {
  pageCount: number;
  pages: { pdfPageNumber: number; widthPt: number; heightPt: number }[];
  outline: PdfOutlineItem[];
  firstPageThumbnailDataUrl?: string;
}

export type SyncStatus = 'disconnected' | 'idle' | 'syncing' | 'offline' | 'error' | 'expired';

export interface GoogleUserProfile {
  email: string;
  name?: string;
  picture?: string;
}

export type SyncQueueEntityType =
  | 'index'
  | 'notebook-meta'
  | 'notebook-pdf'
  | 'notebook-delete'
  | 'page'
  | 'page-delete'
  | 'sticker'
  | 'sticker-delete';

export interface SyncQueueItem {
  id: string;
  entityType: SyncQueueEntityType;
  entityId: string;
  notebookId?: string;
  updatedAt: number;
}

export interface SyncTombstones {
  folders: Record<string, number>;
  notebooks: Record<string, number>;
  pages: Record<string, { notebookId: string; deletedAt: number }>;
  stickers: Record<string, number>;
}

export interface SyncoteRemoteNotebookManifest {
  id: string;
  updatedAt: number;
  hasSourcePdf: boolean;
  pages: Record<string, { revision: number; updatedAt: number }>;
}

export interface SyncoteRemoteIndex {
  schemaVersion: number;
  updatedAt: number;
  folders: Folder[];
  notebooks: Record<string, SyncoteRemoteNotebookManifest>;
  stickers: Record<string, { id: string; createdAt: number; updatedAt?: number }>;
  tombstones: SyncTombstones;
}

export interface CalendarEventItem {
  id: string;
  summary: string;
  description?: string;
  location?: string;
  start: string;
  end: string;
  allDay: boolean;
  htmlLink?: string;
}
