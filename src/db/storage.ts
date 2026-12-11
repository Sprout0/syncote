import Dexie, { type Table } from 'dexie';
import {
  SYNCOTE_SCHEMA_VERSION,
  type AppSettings,
  type Folder,
  type NotebookMeta,
  type PageData,
  type PageElement,
  type PageRef,
  type PaperTemplate,
  type SPenButtonAction,
  type StickerItem,
  type Stroke,
  type ViewMode,
} from '../types/schema.ts';
import { inspectPdfBlob, releasePdfDocument } from '../engine/pdfLoader.ts';
import { generateSampleDiaryPdf } from '../engine/sampleDiary.ts';
import {
  createId,
  createTemplatePageRef,
  getTodayDateKey,
} from '../utils/pageOps.ts';
import { COVER_PALETTE, DEFAULT_SETTINGS, DEFAULT_STICKERS } from './defaults.ts';

export interface PdfBlobRecord {
  notebookId: string;
  blob: Blob;
  updatedAt: number;
}

export interface SettingsRecord {
  key: string;
  value: unknown;
}

class SyncoteDatabase extends Dexie {
  folders!: Table<Folder, string>;
  notebooks!: Table<NotebookMeta, string>;
  pages!: Table<PageData, string>;
  pdfBlobs!: Table<PdfBlobRecord, string>;
  settings!: Table<SettingsRecord, string>;
  stickers!: Table<StickerItem, string>;

  constructor() {
    super('syncote_db_v1');
    this.version(1).stores({
      folders: 'id, parentId, updatedAt',
      notebooks: 'id, folderId, isPrimaryDiary, favorite, updatedAt',
      pages: 'pageId, notebookId, updatedAt',
      pdfBlobs: 'notebookId',
      settings: 'key',
    });
    this.version(2).stores({
      folders: 'id, parentId, updatedAt',
      notebooks: 'id, folderId, isPrimaryDiary, favorite, updatedAt',
      pages: 'pageId, notebookId, updatedAt',
      pdfBlobs: 'notebookId',
      settings: 'key',
      stickers: 'id, category, createdAt',
    });
    this.on('versionchange', () => {
      this.close();
    });
  }
}

export const db = new SyncoteDatabase();

const SETTINGS_KEY = 'app_settings_v1';

export async function loadAppSettings(): Promise<AppSettings> {
  const row = await db.settings.get(SETTINGS_KEY);
  if (!row || !row.value || typeof row.value !== 'object') {
    return DEFAULT_SETTINGS;
  }
  const saved = row.value as Partial<AppSettings>;
  const rawAction = (saved as { sPenButtonAction?: string }).sPenButtonAction;
  const sPenButtonAction: SPenButtonAction =
    rawAction === 'toggle' || rawAction === 'hover-toggle'
      ? 'toggle'
      : rawAction === 'one-shot'
        ? 'one-shot'
        : rawAction === 'contact-erase' || rawAction === 'hover-erase'
          ? 'contact-erase'
          : 'off';
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    sPenButtonAction,
    textDefaults: {
      ...DEFAULT_SETTINGS.textDefaults,
      ...(saved.textDefaults ?? {}),
    },
    penConfigs: {
      ...DEFAULT_SETTINGS.penConfigs,
      ...(saved.penConfigs ?? {}),
    },
    penFavorites:
      Array.isArray(saved.penFavorites) && saved.penFavorites.length > 0
        ? saved.penFavorites
        : DEFAULT_SETTINGS.penFavorites,
  };
}

export async function saveAppSettings(settings: AppSettings): Promise<void> {
  await db.settings.put({ key: SETTINGS_KEY, value: settings });
}

export async function listStickers(): Promise<StickerItem[]> {
  let custom: StickerItem[] = [];
  try {
    const builtinIds = new Set(DEFAULT_STICKERS.map((s) => s.id));
    const rows = await db.stickers.orderBy('createdAt').reverse().toArray();
    custom = rows.filter((s) => !builtinIds.has(s.id));
  } catch {
    custom = [];
  }
  return [...custom, ...DEFAULT_STICKERS];
}

export async function addSticker(item: StickerItem): Promise<StickerItem> {
  await db.stickers.put(item);
  return item;
}

export async function deleteSticker(id: string): Promise<void> {
  await db.stickers.delete(id);
}

export async function listFolders(): Promise<Folder[]> {
  return db.folders.orderBy('createdAt').toArray();
}

export async function listNotebooks(): Promise<NotebookMeta[]> {
  return db.notebooks.orderBy('updatedAt').reverse().toArray();
}

export async function createFolder(name: string, parentId: string | null = null): Promise<Folder> {
  const now = Date.now();
  const folder: Folder = {
    id: createId('fld'),
    name: name.trim() || '새 폴더',
    parentId,
    createdAt: now,
    updatedAt: now,
  };
  await db.folders.put(folder);
  return folder;
}

export async function renameFolder(folderId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await db.folders.update(folderId, { name: trimmed, updatedAt: Date.now() });
}

export async function deleteFolder(folderId: string): Promise<void> {
  await db.transaction('rw', db.folders, db.notebooks, async () => {
    await db.notebooks.where('folderId').equals(folderId).modify({ folderId: null });
    await db.folders.delete(folderId);
  });
}

export async function createTemplateNotebook(params: {
  title: string;
  template: PaperTemplate;
  coverColor?: string;
  folderId?: string | null;
  tags?: string[];
  viewMode?: ViewMode;
}): Promise<NotebookMeta> {
  const now = Date.now();
  const firstPage = createTemplatePageRef(params.template);
  const notebookId = createId('nb');
  const notebook: NotebookMeta = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: notebookId,
    title: params.title.trim() || '새 노트',
    folderId: params.folderId ?? null,
    tags: params.tags ?? [],
    favorite: false,
    isPrimaryDiary: false,
    coverColor: params.coverColor ?? COVER_PALETTE[0],
    viewMode: params.viewMode ?? 'vertical',
    hasSourcePdf: false,
    pages: [firstPage],
    dateMap: {},
    lastOpenedPageId: firstPage.pageId,
    createdAt: now,
    updatedAt: now,
  };

  const pageData: PageData = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    pageId: firstPage.pageId,
    notebookId,
    revision: 1,
    updatedAt: now,
    strokes: [],
    elements: [],
  };

  await db.transaction('rw', db.notebooks, db.pages, async () => {
    await db.notebooks.put(notebook);
    await db.pages.put(pageData);
  });

  return notebook;
}

export async function importPdfNotebook(params: {
  fileName: string;
  blob: Blob;
  folderId?: string | null;
  tags?: string[];
  coverColor?: string;
  viewMode?: ViewMode;
  dateMapByPdfPage?: Record<string, number>;
  markPrimaryIfNone?: boolean;
}): Promise<NotebookMeta> {
  const inspected = await inspectPdfBlob(params.blob);
  const now = Date.now();
  const notebookId = createId('nb');
  const cleanTitle = params.fileName.replace(/\.pdf$/i, '').trim() || 'PDF 노트';

  const pages: PageRef[] = inspected.pages.map((p) => ({
    pageId: createId('pg'),
    sourceType: 'pdf',
    pdfPageNumber: p.pdfPageNumber,
    widthPt: p.widthPt,
    heightPt: p.heightPt,
    rotation: 0,
    bookmarked: false,
  }));

  const dateMap: Record<string, string> = {};
  if (params.dateMapByPdfPage) {
    for (const [dateKey, pdfPageNum] of Object.entries(params.dateMapByPdfPage)) {
      const target = pages.find((pg) => pg.pdfPageNumber === pdfPageNum);
      if (target) {
        dateMap[dateKey] = target.pageId;
      }
    }
  }

  let isPrimaryDiary = false;
  if (params.markPrimaryIfNone) {
    const existingPrimary = await db.notebooks
      .filter((nb) => nb.isPrimaryDiary)
      .first();
    isPrimaryDiary = !existingPrimary;
  }

  const notebook: NotebookMeta = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: notebookId,
    title: cleanTitle,
    folderId: params.folderId ?? null,
    tags: params.tags ?? [],
    favorite: false,
    isPrimaryDiary,
    coverColor: params.coverColor ?? COVER_PALETTE[0],
    thumbnailDataUrl: inspected.firstPageThumbnailDataUrl,
    viewMode: params.viewMode ?? 'single',
    hasSourcePdf: true,
    pages,
    dateMap,
    lastOpenedPageId: pages[0]?.pageId,
    createdAt: now,
    updatedAt: now,
  };

  await db.transaction('rw', db.notebooks, db.pdfBlobs, async () => {
    await db.notebooks.put(notebook);
    await db.pdfBlobs.put({
      notebookId,
      blob: params.blob,
      updatedAt: now,
    });
  });

  return notebook;
}

export async function createSampleDiaryNotebook(
  folderId: string | null = null,
): Promise<NotebookMeta> {
  const today = new Date();
  const { pdfBytes, dailyPageNumber } = await generateSampleDiaryPdf(today);
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  const todayKey = getTodayDateKey(today);

  return importPdfNotebook({
    fileName: `${today.getFullYear()} 샘플 디지털 다이어리.pdf`,
    blob,
    folderId,
    tags: ['다이어리', '샘플'],
    coverColor: '#2c3e50',
    viewMode: 'single',
    dateMapByPdfPage: {
      [todayKey]: dailyPageNumber,
    },
    markPrimaryIfNone: true,
  });
}

export async function loadNotebookPages(notebookId: string): Promise<Map<string, PageData>> {
  const rows = await db.pages.where('notebookId').equals(notebookId).toArray();
  const map = new Map<string, PageData>();
  for (const row of rows) {
    map.set(row.pageId, {
      ...row,
      elements: Array.isArray(row.elements) ? row.elements : [],
    });
  }
  return map;
}

export async function savePageData(
  notebookId: string,
  pageId: string,
  strokes: Stroke[],
  elements: PageElement[] = [],
): Promise<PageData> {
  const existing = await db.pages.get(pageId);
  const now = Date.now();
  const nextData: PageData = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    pageId,
    notebookId,
    revision: (existing?.revision ?? 0) + 1,
    updatedAt: now,
    strokes,
    elements,
  };
  await db.transaction('rw', db.pages, db.notebooks, async () => {
    await db.pages.put(nextData);
    await db.notebooks.update(notebookId, { updatedAt: now });
  });
  return nextData;
}

export async function savePageStrokes(
  notebookId: string,
  pageId: string,
  strokes: Stroke[],
): Promise<PageData> {
  const existing = await db.pages.get(pageId);
  return savePageData(notebookId, pageId, strokes, existing?.elements ?? []);
}

export async function deletePageData(pageId: string): Promise<void> {
  await db.pages.delete(pageId);
}

export async function getNotebookPdfBlob(notebookId: string): Promise<Blob | null> {
  const rec = await db.pdfBlobs.get(notebookId);
  return rec?.blob ?? null;
}

export async function updateNotebookMeta(
  notebookId: string,
  patch: Partial<NotebookMeta>,
): Promise<NotebookMeta | undefined> {
  const now = Date.now();
  await db.notebooks.update(notebookId, { ...patch, updatedAt: now });
  return db.notebooks.get(notebookId);
}

export async function setPrimaryDiary(notebookId: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.notebooks, async () => {
    await db.notebooks.toCollection().modify((nb) => {
      nb.isPrimaryDiary = nb.id === notebookId;
    });
    await db.notebooks.update(notebookId, { updatedAt: now });
  });
}

export async function deleteNotebook(notebookId: string): Promise<void> {
  await releasePdfDocument(notebookId);
  await db.transaction('rw', db.notebooks, db.pages, db.pdfBlobs, async () => {
    await db.pages.where('notebookId').equals(notebookId).delete();
    await db.pdfBlobs.delete(notebookId);
    await db.notebooks.delete(notebookId);
  });
}
