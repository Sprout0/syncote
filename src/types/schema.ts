export const SYNCOTE_SCHEMA_VERSION = 1;

export type ViewMode = 'vertical' | 'single' | 'spread';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ToolbarDock = 'top' | 'left' | 'right';
export type PaperTemplate = 'blank' | 'lined' | 'grid' | 'dot' | 'cornell';
export type PenKind = 'fountain' | 'ballpoint' | 'brush' | 'highlighter';
export type EraserMode = 'stroke' | 'partial';
export type ActiveTool = PenKind | 'eraser' | 'hand';

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PageRef {
  pageId: string;
  sourceType: 'pdf' | 'template';
  pdfPageNumber?: number; // 1-based page number in source.pdf
  template?: PaperTemplate;
  paperColor?: string;
  widthPt: number;
  heightPt: number;
  rotation: 0 | 90 | 180 | 270;
  bookmarked?: boolean;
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
  createdAt: number;
  updatedAt: number;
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
}

export interface PageData {
  schemaVersion: number;
  pageId: string;
  notebookId: string;
  revision: number;
  updatedAt: number;
  strokes: Stroke[];
  /** Reserved for Milestone 2 (text boxes, stickers, images, masking tapes) */
  elements?: unknown[];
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

export interface AppSettings {
  themeMode: ThemeMode;
  toolbarDock: ToolbarDock;
  palmRejection: boolean;
  pdfNightMode: boolean;
  eraserMode: EraserMode;
  eraserSize: number;
  highlighterOnlyEraser: boolean;
  straightLineHighlighter: boolean;
  penConfigs: Record<PenKind, PenPresetConfig>;
  penFavorites: PenFavorite[];
}

export interface PdfLinkAnnotation {
  id: string;
  /** Normalized [0..1] rectangle in rendered (post-rotation) page coordinates */
  x: number;
  y: number;
  w: number;
  h: number;
  targetPdfPageNumber?: number;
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
