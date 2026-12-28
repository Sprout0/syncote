import type {
  AppSettings,
  Folder,
  NotebookMeta,
  PageData,
  StickerItem,
} from '../types/schema.ts';
import { createId } from '../utils/pageOps.ts';
import { collectAssetIds, collectNotebookAssetIds, type AssetRecord } from './pageAssets.ts';
import {
  addRestoredNotebook,
  addRestoredShared,
  db,
  loadAppSettings,
  loadSyncTombstones,
  saveAppSettings,
} from './storage.ts';

/**
 * Backup file (.syncote): everything on this device in one file.
 *
 *   "SYNCOTE-BACKUP-1 <index length, 10 digits>\n" | index (JSON) | parts back to back
 *
 * Each part is one record (JSON) or one source PDF (raw bytes); the index lists their sizes. So
 * neither writing nor reading ever holds all notes and PDFs in memory at once.
 */
const MAGIC = 'SYNCOTE-BACKUP-';
const VERSION = 1;
const HEADER_LENGTH = MAGIC.length + 13;
const LAST_BACKUP_KEY = 'last_backup_at';

type PartKind = 'folder' | 'sticker' | 'settings' | 'notebook' | 'page' | 'asset' | 'pdf';
interface PartInfo {
  kind: PartKind;
  /** Record id; for pages and PDFs see `notebookId` */
  id: string;
  notebookId?: string;
  size: number;
}
interface BackupIndex {
  createdAt: number;
  parts: PartInfo[];
}

export interface BackupFile {
  createdAt: number;
  parts: (PartInfo & { read: (type?: string) => Blob })[];
}

export interface BackupSummary {
  createdAt: number;
  notebooks: number;
  /** Notebooks of the backup that are on this device already */
  existing: number;
}

export interface RestoreOptions {
  /** Notebooks still on this device: add the backup version as a copy (else they are skipped) */
  copyExisting: boolean;
  /** Pens, toolbar and other settings too */
  settings: boolean;
}

export interface RestoreReport {
  added: number;
  copied: number;
  skipped: number;
}

export async function createBackup(): Promise<{ blob: Blob; notebooks: number }> {
  const parts: PartInfo[] = [];
  const blobs: Blob[] = [];
  const add = (info: Omit<PartInfo, 'size'>, blob: Blob) => {
    parts.push({ ...info, size: blob.size });
    blobs.push(blob);
  };
  const addJson = (info: Omit<PartInfo, 'size'>, record: unknown) =>
    add(info, new Blob([JSON.stringify(record)]));

  // One read transaction, so the file shows a single moment
  const notebooks = await db.transaction(
    'r',
    [db.folders, db.stickers, db.settings, db.notebooks, db.pages, db.assets, db.pdfBlobs],
    async () => {
      for (const folder of await db.folders.toArray()) addJson({ kind: 'folder', id: folder.id }, folder);
      for (const sticker of await db.stickers.toArray()) {
        if (!sticker.id.startsWith('stk_builtin_')) addJson({ kind: 'sticker', id: sticker.id }, sticker);
      }
      addJson({ kind: 'settings', id: 'settings' }, await loadAppSettings());
      const metas = await db.notebooks.toArray();
      const assetIds = new Set<string>();
      for (const meta of metas) {
        addJson({ kind: 'notebook', id: meta.id }, meta);
        for (const id of collectNotebookAssetIds(meta)) assetIds.add(id);
        for (const page of await db.pages.where('notebookId').equals(meta.id).toArray()) {
          addJson({ kind: 'page', id: page.pageId, notebookId: meta.id }, page);
          for (const id of collectAssetIds(page)) assetIds.add(id);
        }
        const pdf = await db.pdfBlobs.get(meta.id);
        if (pdf) add({ kind: 'pdf', id: meta.id, notebookId: meta.id }, pdf.blob);
      }
      for (const id of assetIds) {
        const asset = await db.assets.get(id);
        if (asset) addJson({ kind: 'asset', id }, asset);
      }
      return metas.length;
    },
  );

  const index = new Blob([JSON.stringify({ createdAt: Date.now(), parts } satisfies BackupIndex)]);
  const header = `${MAGIC}${VERSION} ${String(index.size).padStart(10, '0')}\n`;
  return {
    blob: new Blob([header, index, ...blobs], { type: 'application/octet-stream' }),
    notebooks,
  };
}

/** Checks a backup file and lists what is in it. Throws an Error whose message can be shown. */
export async function readBackup(file: Blob): Promise<BackupFile> {
  const header = await file.slice(0, HEADER_LENGTH).text();
  if (!header.startsWith(MAGIC)) throw new Error('Syncote 백업 파일이 아닙니다.');
  const match = /^(\d) (\d{10})\n$/.exec(header.slice(MAGIC.length));
  if (match && Number(match[1]) > VERSION) {
    throw new Error('더 새로운 버전의 앱에서 만든 백업입니다. 앱을 새로고침한 뒤 다시 시도해 주세요.');
  }
  const damaged = new Error('백업 파일이 손상되었거나 끝까지 저장되지 않았습니다.');
  if (!match) throw damaged;
  const bodyStart = HEADER_LENGTH + Number(match[2]);
  let index: BackupIndex;
  try {
    index = JSON.parse(await file.slice(HEADER_LENGTH, bodyStart).text()) as BackupIndex;
  } catch {
    throw damaged;
  }
  let offset = bodyStart;
  const parts = index.parts.map((part) => {
    const start = offset;
    offset += part.size;
    return { ...part, read: (type?: string) => file.slice(start, start + part.size, type) };
  });
  if (offset !== file.size) throw damaged;
  return { createdAt: index.createdAt, parts };
}

export async function summarizeBackup(backup: BackupFile): Promise<BackupSummary> {
  const ids = backup.parts.filter((p) => p.kind === 'notebook').map((p) => p.id);
  const here = await db.notebooks.bulkGet(ids);
  return {
    createdAt: backup.createdAt,
    notebooks: ids.length,
    existing: here.filter(Boolean).length,
  };
}

async function parse<T>(part: BackupFile['parts'][number]): Promise<T> {
  return JSON.parse(await part.read().text()) as T;
}

/** Same notebook under new ids; links between its pages keep pointing inside the copy */
function withNewIds(meta: NotebookMeta, pages: PageData[]): { meta: NotebookMeta; pages: PageData[] } {
  const notebookId = createId('nb');
  const newIds = new Map(meta.pages.map((p) => [p.pageId, createId('pg')]));
  const mapped = (id: string) => newIds.get(id) ?? id;
  return {
    meta: {
      ...meta,
      id: notebookId,
      pages: meta.pages.map((p) => ({ ...p, pageId: mapped(p.pageId) })),
      dateMap: Object.fromEntries(Object.entries(meta.dateMap).map(([d, id]) => [d, mapped(id)])),
      ...(meta.lastOpenedPageId ? { lastOpenedPageId: mapped(meta.lastOpenedPageId) } : {}),
    },
    pages: pages
      .filter((p) => newIds.has(p.pageId))
      .map((p) => ({
        ...p,
        notebookId,
        pageId: mapped(p.pageId),
        elements: (p.elements ?? []).map((el) =>
          el.linkPageId ? { ...el, linkPageId: mapped(el.linkPageId) } : el,
        ),
      })),
  };
}

/**
 * Adds the backup's notes to this device. Nothing here is ever overwritten or removed.
 * Each notebook is written in one go, so an interrupted restore leaves only complete notebooks
 * and can simply be run again.
 */
export async function restoreBackup(
  backup: BackupFile,
  options: RestoreOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<RestoreReport> {
  const of = (kind: PartKind) => backup.parts.filter((p) => p.kind === kind);
  const tombstones = await loadSyncTombstones();
  const report: RestoreReport = { added: 0, copied: 0, skipped: 0 };

  // Folders: same id if possible; one deleted here comes back as a new folder
  const folderIds = new Map<string, string>();
  const foldersHere = await db.folders.toArray();
  const newFolders: Folder[] = [];
  for (const part of of('folder')) {
    const folder = await parse<Folder>(part);
    const same =
      foldersHere.find((f) => f.id === folder.id) ??
      (tombstones.folders[folder.id] ? foldersHere.find((f) => f.name === folder.name) : undefined);
    const id = same?.id ?? (tombstones.folders[folder.id] ? createId('fld') : folder.id);
    folderIds.set(folder.id, id);
    if (!same) newFolders.push({ ...folder, id });
  }
  const stickersHere = new Set(await db.stickers.toCollection().primaryKeys());
  const newStickers: StickerItem[] = [];
  for (const part of of('sticker')) {
    if (stickersHere.has(part.id)) continue;
    const sticker = await parse<StickerItem>(part);
    newStickers.push(tombstones.stickers[part.id] ? { ...sticker, id: createId('stk') } : sticker);
  }
  await addRestoredShared(newFolders, newStickers);

  const assetParts = new Map(of('asset').map((p) => [p.id, p]));
  const notebookParts = of('notebook');
  for (const [i, part] of notebookParts.entries()) {
    onProgress?.(i, notebookParts.length);
    const isHere = Boolean(await db.notebooks.get(part.id));
    if (isHere && !options.copyExisting) {
      report.skipped += 1;
      continue;
    }
    let meta = await parse<NotebookMeta>(part);
    let pages: PageData[] = [];
    for (const p of backup.parts) {
      if (p.kind === 'page' && p.notebookId === part.id) pages.push(await parse<PageData>(p));
    }
    const assets: AssetRecord[] = [];
    for (const id of new Set([...collectNotebookAssetIds(meta), ...pages.flatMap((p) => collectAssetIds(p))])) {
      const asset = assetParts.get(id);
      if (asset && !(await db.assets.get(id))) assets.push(await parse<AssetRecord>(asset));
    }
    const pdfPart = backup.parts.find((p) => p.kind === 'pdf' && p.id === part.id);
    // Own copy of the bytes: the picked file may be moved or deleted later
    const pdf = pdfPart
      ? new Blob([await pdfPart.read().arrayBuffer()], { type: 'application/pdf' })
      : null;

    if (isHere || tombstones.notebooks[part.id]) ({ meta, pages } = withNewIds(meta, pages));
    const others = await db.notebooks.toArray();
    await addRestoredNotebook(
      {
        ...meta,
        title: isHere ? `${meta.title} (백업)` : meta.title,
        folderId: meta.folderId ? (folderIds.get(meta.folderId) ?? null) : null,
        isPrimaryDiary: meta.isPrimaryDiary && !others.some((n) => n.isPrimaryDiary),
        ...(meta.isQuickMemo ? { isQuickMemo: !others.some((n) => n.isQuickMemo) } : {}),
        // In the trash: 30 days from now, or it could be purged at the next start
        ...(meta.trashedAt ? { trashedAt: Date.now() } : {}),
      },
      pages,
      assets,
      pdf,
    );
    if (isHere) report.copied += 1;
    else report.added += 1;
  }

  const [settingsPart] = of('settings');
  if (options.settings && settingsPart) {
    const [here, saved] = [await loadAppSettings(), await parse<AppSettings>(settingsPart)];
    await saveAppSettings({ ...saved, googleClientId: here.googleClientId || saved.googleClientId });
  }
  return report;
}

export async function markBackupMade(at = Date.now()): Promise<void> {
  await db.settings.put({ key: LAST_BACKUP_KEY, value: at });
}

export async function getLastBackupAt(): Promise<number | null> {
  const value = (await db.settings.get(LAST_BACKUP_KEY))?.value;
  return typeof value === 'number' ? value : null;
}
