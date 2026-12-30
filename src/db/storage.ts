import Dexie, { type Table } from 'dexie';
import {
  SYNCOTE_SCHEMA_VERSION,
  type AppSettings,
  type Folder,
  type ImageQualityPreset,
  type NotebookMeta,
  type PageData,
  type PageElement,
  type DiaryTemplate,
  type PageRef,
  type PaperTemplate,
  type SPenButtonAction,
  type StickerItem,
  type Stroke,
  type SyncQueueItem,
  type SyncTombstones,
  type ViewMode,
} from '../types/schema.ts';
// pdf.js / pdf-lib are loaded on demand (code splitting): see loadPdfLoader / sampleDiary below

let pdfLoaderModule: Promise<typeof import('../engine/pdfLoader.ts')> | null = null;
function loadPdfLoader(): Promise<typeof import('../engine/pdfLoader.ts')> {
  pdfLoaderModule ??= import('../engine/pdfLoader.ts');
  return pdfLoaderModule;
}

async function releasePdfDocument(notebookId: string): Promise<void> {
  const mod = await loadPdfLoader();
  await mod.releasePdfDocument(notebookId);
}
import {
  createId,
  createTemplatePageRef,
} from '../utils/pageOps.ts';
import { COVER_PALETTE, DEFAULT_SETTINGS, DEFAULT_STICKERS } from './defaults.ts';
import { normalizeToolbarLayout } from '../engine/toolbarLayout.ts';
import { stampNotebookPatch } from '../engine/notebookChanges.ts';
import {
  collectAssetIds,
  collectNotebookAssetIds,
  dehydratePage,
  findMissingAssetIds,
  forgetAssetIds,
  hydratePage,
  pageHasInlineImages,
  type AssetRecord,
  type AssetStore,
} from './pageAssets.ts';
import { LOCAL_DB_NAME } from '../utils/appChannel.ts';
import { addUnseenChanges, stickerVersion } from '../sync/conflictMerge.ts';
import type { UnsavedChanges } from '../engine/unsavedJournal.ts';
// Pure layout data only (no pdf-lib), so it stays in the main chunk cheaply
import { DIARY_YEAR, templateElementsForPage } from '../engine/sampleDiaryLayout.ts';

export interface PdfBlobRecord {
  notebookId: string;
  blob: Blob;
  updatedAt: number;
}

export interface SettingsRecord {
  key: string;
  value: unknown;
}

export interface SyncMetaRecord {
  key: string;
  value: unknown;
}

export function createEmptyTombstones(): SyncTombstones {
  return {
    folders: {},
    notebooks: {},
    pages: {},
    stickers: {},
  };
}

class SyncoteDatabase extends Dexie {
  folders!: Table<Folder, string>;
  notebooks!: Table<NotebookMeta, string>;
  pages!: Table<PageData, string>;
  pdfBlobs!: Table<PdfBlobRecord, string>;
  settings!: Table<SettingsRecord, string>;
  stickers!: Table<StickerItem, string>;
  syncQueue!: Table<SyncQueueItem, string>;
  syncMeta!: Table<SyncMetaRecord, string>;
  assets!: Table<AssetRecord, string>;

  constructor() {
    super(LOCAL_DB_NAME);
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
    this.version(3).stores({
      folders: 'id, parentId, updatedAt',
      notebooks: 'id, folderId, isPrimaryDiary, favorite, updatedAt',
      pages: 'pageId, notebookId, updatedAt',
      pdfBlobs: 'notebookId',
      settings: 'key',
      stickers: 'id, category, createdAt',
      syncQueue: 'id, entityType, entityId, updatedAt',
      syncMeta: 'key',
    });
    this.version(4).stores({
      folders: 'id, parentId, createdAt, updatedAt',
      notebooks: 'id, folderId, isPrimaryDiary, favorite, updatedAt',
      pages: 'pageId, notebookId, updatedAt',
      pdfBlobs: 'notebookId',
      settings: 'key',
      stickers: 'id, category, createdAt',
      syncQueue: 'id, entityType, entityId, updatedAt',
      syncMeta: 'key',
    });
    // v5: content-addressed image assets separated from page JSON
    this.version(5).stores({
      folders: 'id, parentId, createdAt, updatedAt',
      notebooks: 'id, folderId, isPrimaryDiary, favorite, updatedAt',
      pages: 'pageId, notebookId, updatedAt',
      pdfBlobs: 'notebookId',
      settings: 'key',
      stickers: 'id, category, createdAt',
      syncQueue: 'id, entityType, entityId, updatedAt',
      syncMeta: 'key',
      assets: 'id, createdAt',
    });
    this.on('versionchange', () => {
      this.close();
    });
  }
}

export const db = new SyncoteDatabase();

/** Local IndexedDB-backed asset store used by page (de)hydration. */
export const localAssetStore: AssetStore = {
  getMany: (ids) => db.assets.bulkGet(ids),
  putIfMissing: async (record) => {
    const exists = await db.assets.get(record.id);
    if (!exists) await db.assets.put(record);
  },
};

export async function getAssetRecord(id: string): Promise<AssetRecord | undefined> {
  return db.assets.get(id);
}

export async function putAssetRecord(record: AssetRecord): Promise<void> {
  await db.assets.put(record);
}

/** Pages as stored (image bytes moved to assets). Used by sync. */
export async function dehydratePageForStorage(page: PageData): Promise<PageData> {
  return dehydratePage(page, localAssetStore);
}

/** Pages ready for the editor (image bytes restored). */
export async function hydratePageFromStorage(page: PageData): Promise<PageData> {
  return hydratePage(page, localAssetStore);
}

export async function loadStoredPage(pageId: string): Promise<PageData | null> {
  const row = await db.pages.get(pageId);
  return row ? hydratePage(row, localAssetStore) : null;
}

export async function findMissingLocalAssetIds(ids: string[]): Promise<string[]> {
  return findMissingAssetIds(ids, localAssetStore);
}

/**
 * One-time local migration: move inline images of pages written by older versions into the
 * asset store. Does not bump revision/updatedAt and does not queue a sync upload (the remote
 * copy stays valid; it is rewritten by reference on the next real edit).
 */
export async function migrateInlinePageImages(): Promise<number> {
  const pages = await db.pages.toArray();
  let migrated = 0;
  for (const page of pages) {
    if (!pageHasInlineImages(page)) continue;
    const dehydrated = await dehydratePage(page, localAssetStore);
    // Never overwrite an edit saved while we were hashing (compare revision atomically)
    const wrote = await db.transaction('rw', db.pages, async () => {
      const current = await db.pages.get(page.pageId);
      if (!current || current.revision !== page.revision) return false;
      await db.pages.put(dehydrated);
      return true;
    });
    if (wrote) migrated += 1;
  }
  return migrated;
}

/** Pictures and PDF pieces of deleted pages that can still be brought back with 되돌리기 */
const heldAssets = new Map<string, number>();
/** Longer than the 되돌리기 button is shown */
const HOLD_MS = 60_000;

export function holdAssetsForUndo(ids: string[]): void {
  for (const id of ids) heldAssets.set(id, Date.now() + HOLD_MS);
}

function isAssetHeld(id: string): boolean {
  const until = heldAssets.get(id) ?? 0;
  if (until <= Date.now()) heldAssets.delete(id);
  return until > Date.now();
}

/**
 * Delete assets that no stored page or notebook references any more (older than `minAgeMs` so an image
 * that is being inserted right now is never collected). In-memory undo history still holds the
 * bytes and re-persists them on the next save if an image is restored.
 */
export async function pruneUnusedAssets(minAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  const cutoff = Date.now() - minAgeMs;
  // One transaction: a page moved or brought back meanwhile must not lose its pictures
  const stale = await db.transaction('rw', db.pages, db.notebooks, db.assets, async () => {
    const referenced = new Set<string>();
    await db.pages.each((page) => {
      for (const id of collectAssetIds(page)) referenced.add(id);
    });
    await db.notebooks.each((nb) => {
      for (const id of collectNotebookAssetIds(nb)) referenced.add(id);
    });
    const ids = (await db.assets.where('createdAt').below(cutoff).primaryKeys()).filter(
      (id) => !referenced.has(id) && !isAssetHeld(id),
    );
    await db.assets.bulkDelete(ids);
    return ids;
  });
  forgetAssetIds(stale);
  return stale.length;
}

export interface StorageDiagnosticsSnapshot {
  notebooks: NotebookMeta[];
  folders: Folder[];
  pages: PageData[];
  pdfBlobs: Array<{ notebookId: string; size: number }>;
  assets: AssetRecord[];
  stickers: StickerItem[];
}

export async function readStorageSnapshotForDiagnostics(): Promise<StorageDiagnosticsSnapshot | null> {
  if (typeof indexedDB === 'undefined') return null;
  const [notebooks, folders, pages, rawPdfBlobs, assets, stickers] = await Promise.all([
    db.notebooks.toArray(),
    db.folders.toArray(),
    db.pages.toArray(),
    db.pdfBlobs.toArray(),
    db.assets.toArray(),
    db.stickers.toArray(),
  ]);
  return {
    notebooks,
    folders,
    pages: pages.map((p) => ({ ...p, elements: Array.isArray(p.elements) ? p.elements : [] })),
    pdfBlobs: rawPdfBlobs.map((rec) => ({
      notebookId: rec.notebookId,
      size: rec.blob?.size ?? 0,
    })),
    assets,
    stickers,
  };
}

/**
 * Atomically replace old asset IDs on all pages, update recompressed custom stickers,
 * enqueue sync operations, and prune replaced assets that are no longer referenced anywhere.
 */
export async function applyRecompressedAssetsInDb(params: {
  replacements: Map<string, string>;
  updatedStickers: StickerItem[];
  now?: number;
}): Promise<{ updatedPagesCount: number; updatedStickersCount: number; prunedAssetIds: string[] }> {
  const { replacements, updatedStickers } = params;
  const now = params.now ?? Date.now();
  let updatedPagesCount = 0;
  let updatedStickersCount = 0;
  let prunedAssetIds: string[] = [];

  await db.transaction(
    'rw',
    [db.pages, db.notebooks, db.stickers, db.assets, db.syncQueue],
    async () => {
      const touchedNotebookIds = new Set<string>();
      if (replacements.size > 0) {
        const allPages = await db.pages.toArray();
        for (const page of allPages) {
          const elements = Array.isArray(page.elements) ? page.elements : [];
          let changed = false;
          const nextElements = elements.map((el) => {
            const isImgOrImgSticker =
              el.kind === 'image' || (el.kind === 'sticker' && el.stickerKind === 'image');
            if (!isImgOrImgSticker || !el.assetId) return el;
            const nextId = replacements.get(el.assetId);
            if (!nextId || nextId === el.assetId) return el;
            changed = true;
            return { ...el, assetId: nextId, dataUrl: '', updatedAt: now } as PageElement;
          });
          if (changed) {
            await db.pages.put({
              ...page,
              revision: page.revision + 1,
              updatedAt: now,
              elements: nextElements,
            });
            touchedNotebookIds.add(page.notebookId);
            await db.syncQueue.put(pageQueueOp(page.notebookId, page.pageId, now));
            updatedPagesCount += 1;
          }
        }
        for (const nbId of touchedNotebookIds) {
          await db.notebooks.update(nbId, { updatedAt: now });
        }
      }

      for (const stk of updatedStickers) {
        await db.stickers.put(stk);
        await db.syncQueue.put(stickerQueueOp(stk.id, now));
        updatedStickersCount += 1;
      }

      if (updatedPagesCount > 0 || updatedStickersCount > 0) {
        await db.syncQueue.put(indexQueueOp(now));
      }

      if (replacements.size > 0) {
        const stillReferenced = new Set<string>();
        await db.pages.each((page) => {
          for (const id of collectAssetIds(page)) stillReferenced.add(id);
        });
        prunedAssetIds = [...replacements.keys()].filter((id) => !stillReferenced.has(id) && !isAssetHeld(id));
        if (prunedAssetIds.length > 0) {
          await db.assets.bulkDelete(prunedAssetIds);
        }
      }
    },
  );

  if (prunedAssetIds.length > 0) {
    forgetAssetIds(prunedAssetIds);
  }

  return { updatedPagesCount, updatedStickersCount, prunedAssetIds };
}

const SETTINGS_KEY = 'app_settings_v1';
const TOMBSTONES_META_KEY = 'tombstones';

export function indexQueueOp(now: number): SyncQueueItem {
  return { id: 'index', entityType: 'index', entityId: 'index', updatedAt: now };
}

export function notebookMetaQueueOp(notebookId: string, now: number): SyncQueueItem {
  return {
    id: `notebook-meta:${notebookId}`,
    entityType: 'notebook-meta',
    entityId: notebookId,
    notebookId,
    updatedAt: now,
  };
}

export function notebookPdfQueueOp(notebookId: string, now: number): SyncQueueItem {
  return {
    id: `notebook-pdf:${notebookId}`,
    entityType: 'notebook-pdf',
    entityId: notebookId,
    notebookId,
    updatedAt: now,
  };
}

function notebookDeleteQueueOp(notebookId: string, now: number): SyncQueueItem {
  return {
    id: `notebook-delete:${notebookId}`,
    entityType: 'notebook-delete',
    entityId: notebookId,
    notebookId,
    updatedAt: now,
  };
}

export function pageQueueOp(notebookId: string, pageId: string, now: number): SyncQueueItem {
  return {
    id: `page:${notebookId}:${pageId}`,
    entityType: 'page',
    entityId: pageId,
    notebookId,
    updatedAt: now,
  };
}

export function pageDeleteQueueOp(notebookId: string, pageId: string, now: number): SyncQueueItem {
  return {
    id: `page-delete:${notebookId}:${pageId}`,
    entityType: 'page-delete',
    entityId: pageId,
    notebookId,
    updatedAt: now,
  };
}

function stickerQueueOp(stickerId: string, now: number): SyncQueueItem {
  return {
    id: `sticker:${stickerId}`,
    entityType: 'sticker',
    entityId: stickerId,
    updatedAt: now,
  };
}

function stickerDeleteQueueOp(stickerId: string, now: number): SyncQueueItem {
  return {
    id: `sticker-delete:${stickerId}`,
    entityType: 'sticker-delete',
    entityId: stickerId,
    updatedAt: now,
  };
}

export async function loadTombstonesInCurrentTx(): Promise<SyncTombstones> {
  const row = await db.syncMeta.get(TOMBSTONES_META_KEY);
  const val = row?.value as Partial<SyncTombstones> | undefined;
  return {
    folders: val?.folders ?? {},
    notebooks: val?.notebooks ?? {},
    pages: val?.pages ?? {},
    stickers: val?.stickers ?? {},
  };
}

export async function enqueueSyncOp(item: SyncQueueItem): Promise<void> {
  await db.syncQueue.put(item);
}

export async function listSyncQueue(): Promise<SyncQueueItem[]> {
  const rows = await db.syncQueue.toArray();
  return rows.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
}

export async function countSyncQueue(): Promise<number> {
  return db.syncQueue.count();
}

export async function removeSyncQueueItems(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.syncQueue.bulkDelete(ids);
}

export async function clearSyncQueue(): Promise<void> {
  await db.syncQueue.clear();
}

export async function getSyncMeta<T>(key: string): Promise<T | undefined> {
  const row = await db.syncMeta.get(key);
  return row?.value as T | undefined;
}

export async function setSyncMeta<T>(key: string, value: T): Promise<void> {
  await db.syncMeta.put({ key, value });
}

export async function deleteSyncMeta(key: string): Promise<void> {
  await db.syncMeta.delete(key);
}

export async function clearAllSyncState(): Promise<void> {
  await db.transaction('rw', db.syncQueue, db.syncMeta, async () => {
    await db.syncQueue.clear();
    await db.syncMeta.clear();
  });
}

export async function loadSyncTombstones(): Promise<SyncTombstones> {
  return loadTombstonesInCurrentTx();
}

export async function saveSyncTombstones(tombstones: SyncTombstones): Promise<void> {
  await db.syncMeta.put({ key: TOMBSTONES_META_KEY, value: tombstones });
}

/** Reads and writes in one step, so a deletion recorded meanwhile is not lost */
export async function updateSyncTombstones(
  update: (current: SyncTombstones) => SyncTombstones,
): Promise<SyncTombstones> {
  return db.transaction('rw', db.syncMeta, async () => {
    const next = update(await loadTombstonesInCurrentTx());
    await saveSyncTombstones(next);
    return next;
  });
}

/** Pages of a notebook whose contents are on Drive but not on this device yet */
const pagesToFetchKey = (notebookId: string) => `pages_to_fetch:${notebookId}`;

export async function loadPagesToFetch(notebookId: string): Promise<string[]> {
  return (await getSyncMeta<string[]>(pagesToFetchKey(notebookId))) ?? [];
}

export async function savePagesToFetch(notebookId: string, pageIds: string[]): Promise<void> {
  if (pageIds.length > 0) await setSyncMeta(pagesToFetchKey(notebookId), pageIds);
  else await deleteSyncMeta(pagesToFetchKey(notebookId));
}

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
  const rawQuality = (saved as { imageQualityPreset?: string }).imageQualityPreset;
  const imageQualityPreset: ImageQualityPreset =
    rawQuality === 'saving' || rawQuality === 'high' ? rawQuality : 'standard';
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    sPenButtonAction,
    imageQualityPreset,
    googleClientId:
      typeof saved.googleClientId === 'string'
        ? saved.googleClientId
        : DEFAULT_SETTINGS.googleClientId,
    autoSyncEnabled:
      typeof saved.autoSyncEnabled === 'boolean'
        ? saved.autoSyncEnabled
        : DEFAULT_SETTINGS.autoSyncEnabled,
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
    pageFitMode: saved.pageFitMode === 'width' ? 'width' : 'page',
    librarySort:
      saved.librarySort === 'title' || saved.librarySort === 'created' ? saved.librarySort : 'recent',
    toolbarLayout: normalizeToolbarLayout(saved.toolbarLayout),
    recentColors: Array.isArray(saved.recentColors)
      ? saved.recentColors
          .filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c))
          .slice(0, 8)
      : [],
  };
}

export async function saveAppSettings(settings: AppSettings): Promise<void> {
  await db.settings.put({ key: SETTINGS_KEY, value: settings });
}

export async function listStickers(): Promise<StickerItem[]> {
  let custom: StickerItem[] = [];
  try {
    const builtinIds = new Set(DEFAULT_STICKERS.map((s) => s.id));
    const rows = await db.stickers.toArray();
    custom = rows
      .filter((s) => !builtinIds.has(s.id))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  } catch {
    custom = [];
  }
  return [...custom, ...DEFAULT_STICKERS];
}

export async function listAllCustomStickers(): Promise<StickerItem[]> {
  const builtinIds = new Set(DEFAULT_STICKERS.map((s) => s.id));
  const rows = await db.stickers.toArray();
  return rows
    .filter((s) => !builtinIds.has(s.id))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export async function addStickers(items: StickerItem[]): Promise<void> {
  if (items.length === 0) return;
  const now = Date.now();
  await db.transaction('rw', db.stickers, db.syncQueue, async () => {
    await db.stickers.bulkPut(items);
    await db.syncQueue.bulkPut([...items.map((s) => stickerQueueOp(s.id, now)), indexQueueOp(now)]);
  });
}

/** Moves stickers to a category (created by using it); returns the changed ones */
export async function setStickerCategory(ids: string[], category: string): Promise<StickerItem[]> {
  const name = category.trim();
  if (!name) return [];
  const now = Date.now();
  return db.transaction('rw', db.stickers, db.syncQueue, async () => {
    const found = (await db.stickers.bulkGet(ids)).filter((s): s is StickerItem => Boolean(s));
    const changed = found
      .filter((s) => s.category !== name)
      // Always later than its last change, even if a device clock is behind
      .map((s) => ({ ...s, category: name, updatedAt: Math.max(now, (s.updatedAt ?? s.createdAt) + 1) }));
    if (changed.length > 0) {
      await db.stickers.bulkPut(changed);
      await db.syncQueue.bulkPut([...changed.map((s) => stickerQueueOp(s.id, now)), indexQueueOp(now)]);
    }
    return changed;
  });
}

export async function deleteStickers(ids: string[]): Promise<void> {
  const custom = ids.filter((id) => !id.startsWith('stk_builtin_'));
  if (custom.length === 0) return;
  const now = Date.now();
  await db.transaction('rw', db.stickers, db.syncQueue, db.syncMeta, async () => {
    await db.stickers.bulkDelete(custom);
    const tombstones = await loadTombstonesInCurrentTx();
    for (const id of custom) tombstones.stickers[id] = now;
    await db.syncMeta.put({ key: TOMBSTONES_META_KEY, value: tombstones });
    await db.syncQueue.bulkDelete(custom.map((id) => `sticker:${id}`));
    await db.syncQueue.bulkPut([...custom.map((id) => stickerDeleteQueueOp(id, now)), indexQueueOp(now)]);
  });
}

export async function listFolders(): Promise<Folder[]> {
  const rows = await db.folders.toArray();
  return rows.sort(
    (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id),
  );
}

export async function listNotebooks(): Promise<NotebookMeta[]> {
  const rows = await db.notebooks.toArray();
  return rows.sort(
    (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id),
  );
}

export async function getNotebookMeta(notebookId: string): Promise<NotebookMeta | undefined> {
  return db.notebooks.get(notebookId);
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
  await db.transaction('rw', db.folders, db.syncQueue, async () => {
    await db.folders.put(folder);
    await db.syncQueue.put(indexQueueOp(now));
  });
  return folder;
}

export async function renameFolder(folderId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  const now = Date.now();
  await db.transaction('rw', db.folders, db.syncQueue, async () => {
    await db.folders.update(folderId, { name: trimmed, updatedAt: now });
    await db.syncQueue.put(indexQueueOp(now));
  });
}

/** null = back to the default colour */
export async function setFolderColor(folderId: string, color: string | null): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.folders, db.syncQueue, async () => {
    // Dexie removes a property that is set to undefined
    await db.folders.update(folderId, { color: color ?? undefined, updatedAt: now });
    await db.syncQueue.put(indexQueueOp(now));
  });
}

export async function deleteFolder(folderId: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.folders, db.notebooks, db.syncQueue, db.syncMeta, async () => {
    const affected = await db.notebooks.where('folderId').equals(folderId).toArray();
    for (const nb of affected) {
      await db.notebooks.update(nb.id, {
        ...stampNotebookPatch(nb, { folderId: null }, now),
        updatedAt: now,
      });
      await db.syncQueue.put(notebookMetaQueueOp(nb.id, now));
    }
    await db.folders.delete(folderId);
    const tombstones = await loadTombstonesInCurrentTx();
    tombstones.folders[folderId] = now;
    await db.syncMeta.put({ key: TOMBSTONES_META_KEY, value: tombstones });
    await db.syncQueue.put(indexQueueOp(now));
  });
}

export async function createTemplateNotebook(params: {
  title: string;
  template: PaperTemplate;
  coverColor?: string;
  folderId?: string | null;
  tags?: string[];
  viewMode?: ViewMode;
  isQuickMemo?: boolean;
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
    ...(params.isQuickMemo ? { isQuickMemo: true } : {}),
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

  await db.transaction('rw', db.notebooks, db.pages, db.syncQueue, async () => {
    await db.notebooks.put(notebook);
    await db.pages.put(pageData);
    await db.syncQueue.bulkPut([
      notebookMetaQueueOp(notebookId, now),
      pageQueueOp(notebookId, firstPage.pageId, now),
      indexQueueOp(now),
    ]);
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
  diaryTemplate?: DiaryTemplate;
}): Promise<NotebookMeta> {
  const { inspectPdfBlob } = await loadPdfLoader();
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
      .filter((nb) => nb.isPrimaryDiary && !nb.trashedAt)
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
    ...(params.diaryTemplate ? { diaryTemplate: params.diaryTemplate } : {}),
    lastOpenedPageId: pages[0]?.pageId,
    createdAt: now,
    updatedAt: now,
  };

  await db.transaction('rw', db.notebooks, db.pdfBlobs, db.syncQueue, async () => {
    await db.notebooks.put(notebook);
    await db.pdfBlobs.put({
      notebookId,
      blob: params.blob,
      updatedAt: now,
    });
    await db.syncQueue.bulkPut([
      notebookMetaQueueOp(notebookId, now),
      notebookPdfQueueOp(notebookId, now),
      indexQueueOp(now),
    ]);
  });

  return notebook;
}

export async function createSampleDiaryNotebook(
  folderId: string | null = null,
  orientation: 'landscape' | 'portrait' = 'landscape',
  layout: 'weekly' | 'daily' = 'weekly',
): Promise<NotebookMeta> {
  const today = new Date();
  const { generateSampleDiaryPdf } = await import('../engine/sampleDiary.ts');
  const { pdfBytes, dateMapByPdfPage } = await generateSampleDiaryPdf(today, {
    orientation,
    layout,
  });
  const variant = [orientation === 'portrait' ? '세로' : '', layout === 'daily' ? '일간' : '']
    .filter(Boolean)
    .join('·');
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });

  return importPdfNotebook({
    fileName: variant ? `2027 기본 다이어리 (${variant}).pdf` : '2027 기본 다이어리.pdf',
    blob,
    folderId,
    tags: ['다이어리', '2027'],
    coverColor: '#334155',
    viewMode: 'single',
    dateMapByPdfPage,
    markPrimaryIfNone: true,
    // Its habit & mood blocks are worked out per page (sampleDiaryLayout), not saved up front
    diaryTemplate: { kind: 'sample-diary', year: DIARY_YEAR, orientation, layout },
  });
}

/** The built-in blocks of a default diary's page, or nothing */
function untouchedPage(nb: NotebookMeta, ref: PageRef): PageData | null {
  const elements = nb.diaryTemplate ? templateElementsForPage(nb.diaryTemplate, ref) : [];
  if (elements.length === 0) return null;
  return {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    pageId: ref.pageId,
    notebookId: nb.id,
    revision: 0,
    updatedAt: 0,
    strokes: [],
    elements,
  };
}

/** Saves what the app could not save before it ended. Notebooks and pages that are gone are skipped. */
export async function saveLeftoverChanges(changes: UnsavedChanges): Promise<void> {
  const { notebookId, pageId } = changes;
  const nb = await db.notebooks.get(notebookId);
  const ref = nb?.pages.find((p) => p.pageId === pageId);
  if (!nb || !ref) return;
  // A page without a row still shows the diary's blocks: they belong to it now
  const saved = (await db.pages.get(pageId)) ?? untouchedPage(nb, ref);
  const left: PageData = { schemaVersion: SYNCOTE_SCHEMA_VERSION, revision: 0, updatedAt: 0, ...changes };
  const page = saved ? addUnseenChanges(saved, left) : left;
  if (page) await savePageData(notebookId, pageId, page.strokes, page.elements, page.deletedIds ?? {});
}

export async function loadNotebookPages(notebookId: string): Promise<Map<string, PageData>> {
  const rows = await db.pages.where('notebookId').equals(notebookId).toArray();
  const map = new Map<string, PageData>();
  for (const row of rows) {
    const page = await hydratePage(
      { ...row, elements: Array.isArray(row.elements) ? row.elements : [] },
      localAssetStore,
    );
    map.set(row.pageId, page);
  }
  // Default diary: pages never saved yet show the diary's built-in habit & mood blocks.
  // They stay in memory only until the page is edited (then saved like any other element).
  const nb = await db.notebooks.get(notebookId);
  if (nb?.diaryTemplate) {
    for (const ref of nb.pages) {
      if (map.has(ref.pageId)) continue;
      const page = untouchedPage(nb, ref);
      if (page) map.set(ref.pageId, page);
    }
  }
  return map;
}

export async function listAllPagesForNotebook(notebookId: string): Promise<PageData[]> {
  const rows = await db.pages.where('notebookId').equals(notebookId).toArray();
  return rows.map((row) => ({
    ...row,
    elements: Array.isArray(row.elements) ? row.elements : [],
  }));
}

/**
 * With `deletedIds`, changes in the stored page that these contents were made without (another
 * tab, a sync) are kept; the result then has other `strokes` than the ones passed in.
 */
export async function savePageData(
  notebookId: string,
  pageId: string,
  strokes: Stroke[],
  elements: PageElement[] = [],
  deletedIds?: Record<string, number>,
): Promise<PageData> {
  const now = Date.now();
  const contents: PageData = await dehydratePage(
    {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId,
      notebookId,
      revision: 1,
      updatedAt: now,
      strokes,
      elements,
    },
    localAssetStore,
  );
  return db.transaction('rw', db.pages, db.notebooks, db.syncQueue, async () => {
    const existing = await db.pages.get(pageId);
    const nextDeletedIds = deletedIds ?? existing?.deletedIds;
    const mine: PageData = {
      ...contents,
      revision: (existing?.revision ?? 0) + 1,
      ...(nextDeletedIds && Object.keys(nextDeletedIds).length > 0 ? { deletedIds: nextDeletedIds } : {}),
    };
    const nextData = (deletedIds && existing && addUnseenChanges(mine, existing)) || mine;
    await db.pages.put(nextData);
    await db.notebooks.update(notebookId, { updatedAt: now });
    await db.syncQueue.bulkPut([
      pageQueueOp(notebookId, pageId, now),
      indexQueueOp(now),
    ]);
    return nextData;
  });
}

export async function savePageStrokes(
  notebookId: string,
  pageId: string,
  strokes: Stroke[],
): Promise<PageData> {
  const existing = await db.pages.get(pageId);
  return savePageData(notebookId, pageId, strokes, existing?.elements ?? []);
}

export async function deletePageData(pageId: string, notebookId?: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.pages, db.syncQueue, db.syncMeta, async () => {
    const existing = await db.pages.get(pageId);
    const resolvedNbId = notebookId ?? existing?.notebookId;
    await db.pages.delete(pageId);
    if (resolvedNbId) {
      const tombstones = await loadTombstonesInCurrentTx();
      tombstones.pages[pageId] = { notebookId: resolvedNbId, deletedAt: now };
      await db.syncMeta.put({ key: TOMBSTONES_META_KEY, value: tombstones });
      await db.syncQueue.delete(`page:${resolvedNbId}:${pageId}`);
      await db.syncQueue.bulkPut([
        pageDeleteQueueOp(resolvedNbId, pageId, now),
        indexQueueOp(now),
      ]);
    }
  });
}

export async function getNotebookPdfBlob(notebookId: string): Promise<Blob | null> {
  const rec = await db.pdfBlobs.get(notebookId);
  return rec?.blob ?? null;
}

export async function hasNotebookPdfBlob(notebookId: string): Promise<boolean> {
  const rec = await db.pdfBlobs.get(notebookId);
  return Boolean(rec?.blob);
}

/** A change to notebook info; as a function it gets the stored notebook, so quick changes add up */
export type NotebookPatch =
  | Partial<NotebookMeta>
  | ((current: NotebookMeta) => Partial<NotebookMeta>);

export async function updateNotebookMeta(
  notebookId: string,
  patch: NotebookPatch,
): Promise<NotebookMeta | undefined> {
  await db.transaction('rw', db.notebooks, db.syncQueue, async () => {
    const current = await db.notebooks.get(notebookId);
    if (!current) return;
    const now = Date.now();
    const next = typeof patch === 'function' ? patch(current) : patch;
    await db.notebooks.update(notebookId, {
      ...stampNotebookPatch(current, next, now),
      updatedAt: now,
    });
    await db.syncQueue.bulkPut([
      notebookMetaQueueOp(notebookId, now),
      indexQueueOp(now),
    ]);
  });
  return db.notebooks.get(notebookId);
}

export async function setPrimaryDiary(notebookId: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.notebooks, db.syncQueue, async () => {
    const all = await db.notebooks.toArray();
    for (const nb of all) {
      const nextPrimary = nb.id === notebookId;
      if (nb.isPrimaryDiary !== nextPrimary || nb.id === notebookId) {
        await db.notebooks.update(nb.id, {
          ...stampNotebookPatch(nb, { isPrimaryDiary: nextPrimary }, now),
          updatedAt: now,
        });
        await db.syncQueue.put(notebookMetaQueueOp(nb.id, now));
      }
    }
    await db.syncQueue.put(indexQueueOp(now));
  });
}

export async function deleteNotebook(notebookId: string): Promise<void> {
  const now = Date.now();
  await releasePdfDocument(notebookId);
  await db.transaction(
    'rw',
    [db.notebooks, db.pages, db.pdfBlobs, db.syncQueue, db.syncMeta],
    async () => {
      await db.pages.where('notebookId').equals(notebookId).delete();
      await db.pdfBlobs.delete(notebookId);
      await db.notebooks.delete(notebookId);

      const staleIds = (await db.syncQueue.filter((it) => it.notebookId === notebookId).toArray()).map(
        (it) => it.id,
      );
      if (staleIds.length > 0) {
        await db.syncQueue.bulkDelete(staleIds);
      }

      const tombstones = await loadTombstonesInCurrentTx();
      tombstones.notebooks[notebookId] = now;
      await db.syncMeta.put({ key: TOMBSTONES_META_KEY, value: tombstones });

      await db.syncQueue.bulkPut([
        notebookDeleteQueueOp(notebookId, now),
        indexQueueOp(now),
      ]);
    },
  );
}

// --- Adding notes from a backup file (see backup.ts); uploaded at the next sync ---

export async function addRestoredShared(folders: Folder[], stickers: StickerItem[]): Promise<void> {
  if (folders.length === 0 && stickers.length === 0) return;
  const now = Date.now();
  await db.transaction('rw', db.folders, db.stickers, db.syncQueue, async () => {
    await db.folders.bulkPut(folders.map((f) => ({ ...f, updatedAt: now })));
    await db.stickers.bulkPut(stickers);
    await db.syncQueue.bulkPut([...stickers.map((s) => stickerQueueOp(s.id, now)), indexQueueOp(now)]);
  });
}

/** Adds a complete notebook (from a backup, or a duplicate) */
export async function addWholeNotebook(
  notebook: NotebookMeta,
  pages: PageData[],
  assets: AssetRecord[],
  pdf: Blob | null,
): Promise<void> {
  const now = Date.now();
  await db.transaction(
    'rw',
    [db.notebooks, db.pages, db.assets, db.pdfBlobs, db.syncQueue],
    async () => {
      // Dated now: a deletion recorded on another device must not remove it again
      await db.notebooks.add({ ...notebook, updatedAt: now });
      await db.pages.bulkPut(pages);
      await db.assets.bulkPut(assets);
      if (pdf) await db.pdfBlobs.put({ notebookId: notebook.id, blob: pdf, updatedAt: now });
      await db.syncQueue.bulkPut([
        notebookMetaQueueOp(notebook.id, now),
        ...(pdf ? [notebookPdfQueueOp(notebook.id, now)] : []),
        ...pages.map((p) => pageQueueOp(notebook.id, p.pageId, now)),
        indexQueueOp(now),
      ]);
    },
  );
}

// --- Non-enqueuing remote apply helpers used solely by syncEngine ---

export async function applyRemoteFolders(folders: Folder[]): Promise<void> {
  await db.transaction('rw', db.folders, async () => {
    await db.folders.clear();
    if (folders.length > 0) {
      await db.folders.bulkPut(folders);
    }
  });
}

export async function applyRemoteNotebookMeta(meta: NotebookMeta): Promise<void> {
  await db.notebooks.put(meta);
}

export async function applyRemotePdfBlob(
  notebookId: string,
  blob: Blob,
  updatedAt: number,
): Promise<void> {
  await db.pdfBlobs.put({ notebookId, blob, updatedAt });
}

/** @param seen the local page that `page` was made from; what was written since is kept */
export async function applyRemotePageData(page: PageData, seen?: PageData): Promise<void> {
  // Remote pages from older app versions may still carry inline images
  const next = await dehydratePage(page, localAssetStore);
  await db.transaction('rw', db.pages, async () => {
    const current = await db.pages.get(page.pageId);
    const written = current && current.updatedAt !== seen?.updatedAt ? addUnseenChanges(next, current) : null;
    await db.pages.put(
      written && current
        ? {
            ...written,
            revision: Math.max(next.revision, current.revision) + 1,
            // Newer than what was synced, so the next sync uploads it
            updatedAt: Math.max(next.updatedAt, current.updatedAt) + 1,
          }
        : next,
    );
  });
}

/** false: the sticker was changed or deleted on this device while the other one was downloaded */
export async function applyRemoteCustomSticker(sticker: StickerItem): Promise<boolean> {
  return db.transaction('rw', db.stickers, db.syncMeta, async () => {
    const local = await db.stickers.get(sticker.id);
    if (local && stickerVersion(local) >= stickerVersion(sticker)) return false;
    const deletedAt = (await loadTombstonesInCurrentTx()).stickers[sticker.id] ?? 0;
    if (deletedAt >= sticker.createdAt) return false;
    await db.stickers.put(sticker);
    return true;
  });
}

export async function applyRemoteDeleteNotebook(notebookId: string): Promise<void> {
  await releasePdfDocument(notebookId);
  await db.transaction('rw', db.notebooks, db.pages, db.pdfBlobs, db.syncQueue, async () => {
    await db.pages.where('notebookId').equals(notebookId).delete();
    await db.pdfBlobs.delete(notebookId);
    await db.notebooks.delete(notebookId);
    const staleIds = (await db.syncQueue.filter((it) => it.notebookId === notebookId).toArray()).map(
      (it) => it.id,
    );
    if (staleIds.length > 0) {
      await db.syncQueue.bulkDelete(staleIds);
    }
  });
}

export async function applyRemoteDeletePage(pageId: string): Promise<void> {
  await db.transaction('rw', db.pages, db.syncQueue, async () => {
    await db.pages.delete(pageId);
    const staleIds = (
      await db.syncQueue.filter((it) => it.entityType === 'page' && it.entityId === pageId).toArray()
    ).map((it) => it.id);
    if (staleIds.length > 0) {
      await db.syncQueue.bulkDelete(staleIds);
    }
  });
}

/** Another device deleted a page that was written on here: dates the page after the deletion */
export async function keepPageAfterDeletion(pageId: string, deletedAt: number): Promise<void> {
  await db.transaction('rw', db.pages, async () => {
    const page = await db.pages.get(pageId);
    if (!page) return;
    await db.pages.put({
      ...page,
      revision: page.revision + 1,
      updatedAt: Math.max(Date.now(), deletedAt + 1),
    });
  });
}

/** This device deleted a page without knowing its latest contents: takes the page back */
export async function restoreRemotePage(page: PageData, deletedAt: number): Promise<void> {
  const now = Math.max(Date.now(), deletedAt + 1, page.updatedAt);
  const row = await dehydratePage(
    { ...page, elements: page.elements ?? [], revision: page.revision + 1, updatedAt: now },
    localAssetStore,
  );
  await db.transaction('rw', db.pages, db.syncQueue, async () => {
    await db.pages.put(row);
    await db.syncQueue.delete(pageDeleteQueueOp(page.notebookId, page.pageId, now).id);
    await db.syncQueue.put(pageQueueOp(page.notebookId, page.pageId, now));
  });
}

export async function applyRemoteDeleteSticker(stickerId: string): Promise<void> {
  await db.transaction('rw', db.stickers, db.syncQueue, async () => {
    await db.stickers.delete(stickerId);
    await db.syncQueue.delete(`sticker:${stickerId}`);
  });
}
