import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageData,
  type StickerItem,
  type SyncTombstones,
  type SyncoteRemoteIndex,
  type SyncoteRemoteNotebookManifest,
} from '../types/schema.ts';
import {
  applyRemoteCustomSticker,
  applyRemoteDeleteNotebook,
  applyRemoteDeletePage,
  applyRemoteDeleteSticker,
  applyRemoteFolders,
  applyRemoteNotebookMeta,
  applyRemotePageData,
  applyRemotePdfBlob,
  dehydratePageForStorage,
  findMissingLocalAssetIds,
  getAssetRecord,
  putAssetRecord,
  createEmptyTombstones,
  deleteSyncMeta,
  getNotebookMeta,
  getNotebookPdfBlob,
  getSyncMeta,
  hasNotebookPdfBlob,
  listAllCustomStickers,
  listAllPagesForNotebook,
  listFolders,
  listNotebooks,
  listSyncQueue,
  keepPageAfterDeletion,
  loadPagesToFetch,
  loadSyncTombstones,
  removeSyncQueueItems,
  restoreRemotePage,
  savePagesToFetch,
  updateSyncTombstones,
  setSyncMeta,
} from '../db/storage.ts';
import { mergeFolders, mergeNotebookMeta, mergePageData, mergeTombstones } from './conflictMerge.ts';
import { blobToDataUrl, collectAssetIds, collectNotebookAssetIds, dataUrlToBlob } from '../db/pageAssets.ts';
import {
  DriveApiError,
  downloadDriveBlobFile,
  downloadDriveJsonFile,
  ensureDriveFolder,
  findDriveItem,
  trashDriveFile,
  uploadDriveBinaryFile,
  uploadDriveJsonFile,
  verifyDriveItemExists,
} from './driveClient.ts';
import { DRIVE_ROOT_FOLDER_NAME } from '../utils/appChannel.ts';

export const DRIVE_ROOT_META_KEY = 'drive_root';
const ASSET_SYNC_PREFIX = 'asset_up:';

export interface DriveRootMeta {
  rootFolderId: string;
  notebooksFolderId: string;
  stickersFolderId: string;
  indexFileId?: string;
  lastSyncedAt: number;
}

interface NotebookSyncRecord {
  folderId: string;
  pagesFolderId?: string;
  metaFileId?: string;
  pdfFileId?: string;
  syncedMetaUpdatedAt: number;
  pdfSynced: boolean;
}

interface PageSyncRecord {
  fileId: string;
  notebookId: string;
  syncedRevision: number;
  syncedUpdatedAt: number;
}

interface StickerSyncRecord {
  fileId: string;
  syncedCreatedAt: number;
  /** stickerVersion() when last synced; missing in records of older app versions */
  syncedVersion?: number;
}

/** When a sticker last changed; the later one wins between devices */
const stickerVersion = (s: { createdAt: number; updatedAt?: number }): number =>
  s.updatedAt ?? s.createdAt;

export interface SyncRunResult {
  uploadedCount: number;
  downloadedCount: number;
  mergedConflicts: number;
  deletedCount: number;
  lastSyncedAt: number;
}

let syncInFlightPromise: Promise<SyncRunResult> | null = null;

async function ensureRootFolders(
  accessToken: string,
  cached?: DriveRootMeta,
): Promise<DriveRootMeta> {
  if (cached?.rootFolderId && cached.notebooksFolderId && cached.stickersFolderId) {
    const validRoot = await verifyDriveItemExists(accessToken, cached.rootFolderId);
    if (validRoot) {
      return cached;
    }
  }

  const rootFolderId = await ensureDriveFolder(accessToken, DRIVE_ROOT_FOLDER_NAME);
  const [notebooksFolderId, stickersFolderId] = await Promise.all([
    ensureDriveFolder(accessToken, 'notebooks', rootFolderId),
    ensureDriveFolder(accessToken, 'stickers', rootFolderId),
  ]);

  return {
    rootFolderId,
    notebooksFolderId,
    stickersFolderId,
    indexFileId: undefined,
    lastSyncedAt: cached?.lastSyncedAt ?? 0,
  };
}

async function uploadJsonSafe(
  accessToken: string,
  params: { fileId?: string; name: string; parentId: string; data: unknown },
): Promise<string> {
  if (params.fileId) {
    try {
      return await uploadDriveJsonFile(accessToken, params);
    } catch (err) {
      if (!(err instanceof DriveApiError) || err.status !== 404) {
        throw err;
      }
    }
  }
  const existing = await findDriveItem(accessToken, {
    name: params.name,
    parentId: params.parentId,
  });
  return uploadDriveJsonFile(accessToken, {
    fileId: existing?.id,
    name: params.name,
    parentId: params.parentId,
    data: params.data,
  });
}

async function uploadBinarySafe(
  accessToken: string,
  params: {
    fileId?: string;
    name: string;
    parentId: string;
    blob: Blob;
    mimeType: string;
  },
): Promise<string> {
  if (params.fileId) {
    try {
      return await uploadDriveBinaryFile(accessToken, params);
    } catch (err) {
      if (!(err instanceof DriveApiError) || err.status !== 404) {
        throw err;
      }
    }
  }
  const existing = await findDriveItem(accessToken, {
    name: params.name,
    parentId: params.parentId,
  });
  return uploadDriveBinaryFile(accessToken, {
    fileId: existing?.id,
    name: params.name,
    parentId: params.parentId,
    blob: params.blob,
    mimeType: params.mimeType,
  });
}

async function downloadJsonWithFallback<T>(
  accessToken: string,
  params: { fileId?: string; name: string; parentId: string },
): Promise<{ data: T; fileId: string } | null> {
  if (params.fileId) {
    try {
      const data = await downloadDriveJsonFile<T>(accessToken, params.fileId);
      return { data, fileId: params.fileId };
    } catch (err) {
      if (!(err instanceof DriveApiError) || err.status !== 404) {
        throw err;
      }
    }
  }
  const found = await findDriveItem(accessToken, {
    name: params.name,
    parentId: params.parentId,
  });
  if (!found) return null;
  const data = await downloadDriveJsonFile<T>(accessToken, found.id);
  return { data, fileId: found.id };
}

function emptyRemoteIndex(): SyncoteRemoteIndex {
  return {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    updatedAt: 0,
    folders: [],
    notebooks: {},
    stickers: {},
    tombstones: createEmptyTombstones(),
  };
}

function areFoldersEqual(a: { id: string; name: string; updatedAt: number }[], b: { id: string; name: string; updatedAt: number }[]): boolean {
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

async function executeIncrementalSync(accessToken: string): Promise<SyncRunResult> {
  let uploadedCount = 0;
  let downloadedCount = 0;
  let mergedConflicts = 0;
  let deletedCount = 0;

  // Snapshot current offline dirty queue so edits added mid-sync stay queued for next run
  const initialQueue = await listSyncQueue();
  const queueSnapshotTs = new Map<string, number>();
  const dirtyMetaNbs = new Set<string>();
  const dirtyPdfNbs = new Set<string>();
  const deletedNbs = new Set<string>();
  const dirtyPages = new Map<string, string>();
  const deletedPages = new Map<string, string>();
  const dirtyStickers = new Set<string>();
  const deletedStickers = new Set<string>();
  let indexDirty = false;

  for (const item of initialQueue) {
    queueSnapshotTs.set(item.id, item.updatedAt);
    if (item.entityType === 'index') indexDirty = true;
    else if (item.entityType === 'notebook-meta') dirtyMetaNbs.add(item.entityId);
    else if (item.entityType === 'notebook-pdf') dirtyPdfNbs.add(item.entityId);
    else if (item.entityType === 'notebook-delete') deletedNbs.add(item.entityId);
    else if (item.entityType === 'page' && item.notebookId) {
      dirtyPages.set(item.entityId, item.notebookId);
    } else if (item.entityType === 'page-delete' && item.notebookId) {
      deletedPages.set(item.entityId, item.notebookId);
    } else if (item.entityType === 'sticker') dirtyStickers.add(item.entityId);
    else if (item.entityType === 'sticker-delete') deletedStickers.add(item.entityId);
  }

  // 1. Ensure Syncote/ folders
  const cachedRoot = await getSyncMeta<DriveRootMeta>(DRIVE_ROOT_META_KEY);
  const rootMeta = await ensureRootFolders(accessToken, cachedRoot);

  // ---- Images and PDF pieces (Syncote/assets/<assetId>) ----------------------------------
  // Page and notebook JSON only reference them by content-addressed assetId; bytes are uploaded once.
  let assetsFolderId: string | null = null;
  const getAssetsFolderId = async (): Promise<string> => {
    if (!assetsFolderId) {
      assetsFolderId = await ensureDriveFolder(accessToken, 'assets', rootMeta.rootFolderId);
    }
    return assetsFolderId;
  };

  const uploadAssets = async (assetIds: string[]): Promise<void> => {
    for (const assetId of assetIds) {
      const uploaded = await getSyncMeta<{ fileId: string; rootFolderId?: string }>(
        `${ASSET_SYNC_PREFIX}${assetId}`,
      );
      if (uploaded?.rootFolderId === rootMeta.rootFolderId) continue;
      const record = await getAssetRecord(assetId);
      if (!record) continue; // never had the bytes locally (still downloading) – nothing to send
      const folderId = await getAssetsFolderId();
      const existing = await findDriveItem(accessToken, { name: assetId, parentId: folderId });
      let fileId = existing?.id;
      if (!fileId) {
        const blob = dataUrlToBlob(record.dataUrl);
        if (!blob) continue;
        fileId = await uploadDriveBinaryFile(accessToken, {
          name: assetId,
          parentId: folderId,
          blob,
          mimeType: blob.type || 'application/octet-stream',
        });
      }
      await setSyncMeta(`${ASSET_SYNC_PREFIX}${assetId}`, {
        fileId,
        rootFolderId: rootMeta.rootFolderId,
      });
    }
  };

  /** Dehydrate a page and make sure every asset it references exists on Drive first. */
  const preparePageForUpload = async (page: PageData): Promise<PageData> => {
    const dehydrated = await dehydratePageForStorage(page);
    await uploadAssets(collectAssetIds(dehydrated));
    return dehydrated;
  };

  /** Download the assets that this device does not have yet. */
  let assetsDownloaded = 0;
  const fetchMissingAssets = async (assetIds: string[]): Promise<void> => {
    const missing = await findMissingLocalAssetIds(assetIds);
    for (const assetId of missing) {
      try {
        const folderId = await getAssetsFolderId();
        const found = await findDriveItem(accessToken, { name: assetId, parentId: folderId });
        if (!found) continue;
        const blob = await downloadDriveBlobFile(accessToken, found.id);
        await putAssetRecord({ id: assetId, dataUrl: await blobToDataUrl(blob), createdAt: Date.now() });
        await setSyncMeta(`${ASSET_SYNC_PREFIX}${assetId}`, {
          fileId: found.id,
          rootFolderId: rootMeta.rootFolderId,
        });
        assetsDownloaded += 1;
      } catch (err) {
        if (err instanceof DriveApiError && (err.status === 401 || err.status === 403)) throw err;
        // Other failures: keep the placeholder and retry on the next sync
      }
    }
  };

  // 2. Download remote syncote-index.json if present
  const remoteIdxRes = await downloadJsonWithFallback<SyncoteRemoteIndex>(accessToken, {
    fileId: rootMeta.indexFileId,
    name: 'syncote-index.json',
    parentId: rootMeta.rootFolderId,
  });
  const remoteIndex = remoteIdxRes?.data ?? null;
  if (remoteIdxRes) {
    rootMeta.indexFileId = remoteIdxRes.fileId;
  }

  // 3. Merge tombstones
  const localTombstones = await loadSyncTombstones();
  let mergedTombstones: SyncTombstones = mergeTombstones(
    localTombstones,
    remoteIndex?.tombstones ?? createEmptyTombstones(),
  );
  /** Adds deletions made on this device since the sync started */
  const addNewDeletions = async (): Promise<void> => {
    mergedTombstones = mergeTombstones(await loadSyncTombstones(), mergedTombstones);
  };

  // 4. Apply remote deletions locally
  const localNotebooksBefore = await listNotebooks();
  const localNbBeforeMap = new Map(localNotebooksBefore.map((nb) => [nb.id, nb]));

  for (const [nbId, deletedAt] of Object.entries(mergedTombstones.notebooks)) {
    const localNb = localNbBeforeMap.get(nbId);
    if (localNb && localNb.updatedAt <= deletedAt) {
      await applyRemoteDeleteNotebook(nbId);
      await deleteSyncMeta(`nb_sync:${nbId}`);
      for (const pg of localNb.pages) {
        await deleteSyncMeta(`pg_sync:${pg.pageId}`);
      }
      deletedCount += 1;
    }
  }

  for (const [pageId, info] of Object.entries(mergedTombstones.pages)) {
    const localPages = await listAllPagesForNotebook(info.notebookId);
    const localPg = localPages.find((p) => p.pageId === pageId);
    if (localPg && localPg.updatedAt <= info.deletedAt && dirtyPages.has(pageId)) {
      // Written on here, which the other device did not know: that ink must not be lost
      await keepPageAfterDeletion(pageId, info.deletedAt);
    } else if (localPg && localPg.updatedAt <= info.deletedAt) {
      await applyRemoteDeletePage(pageId);
      await deleteSyncMeta(`pg_sync:${pageId}`);
      deletedCount += 1;
    }
  }

  const localCustomStickersBefore = await listAllCustomStickers();
  const localStickerBeforeMap = new Map(localCustomStickersBefore.map((s) => [s.id, s]));
  for (const [stkId, deletedAt] of Object.entries(mergedTombstones.stickers)) {
    const localStk = localStickerBeforeMap.get(stkId);
    if (localStk && localStk.createdAt <= deletedAt) {
      await applyRemoteDeleteSticker(stkId);
      await deleteSyncMeta(`stk_sync:${stkId}`);
      deletedCount += 1;
    }
  }

  // 5. Push local deletions to Drive
  for (const nbId of deletedNbs) {
    const nbSync = await getSyncMeta<NotebookSyncRecord>(`nb_sync:${nbId}`);
    if (nbSync?.folderId) {
      await trashDriveFile(accessToken, nbSync.folderId);
    } else {
      const remoteFolder = await findDriveItem(accessToken, {
        name: nbId,
        parentId: rootMeta.notebooksFolderId,
      });
      if (remoteFolder) await trashDriveFile(accessToken, remoteFolder.id);
    }
    await deleteSyncMeta(`nb_sync:${nbId}`);
    deletedCount += 1;
  }

  /** Deleted here without knowing their latest contents (written on another device), by notebook */
  const unseenPages = new Map<string, Map<string, { fileId: string; page: PageData }>>();
  for (const [pageId, nbId] of deletedPages.entries()) {
    const pgSync = await getSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`);
    const remotePg = remoteIndex?.notebooks[nbId]?.pages[pageId];
    if (
      remotePg &&
      (pgSync ? remotePg.updatedAt > pgSync.syncedUpdatedAt : (await loadPagesToFetch(nbId)).includes(pageId)) &&
      (await getNotebookMeta(nbId))
    ) {
      const nbFolderId = await ensureDriveFolder(accessToken, nbId, rootMeta.notebooksFolderId);
      const pgRes = await downloadJsonWithFallback<PageData>(accessToken, {
        fileId: pgSync?.fileId,
        name: `${pageId}.json`,
        parentId: await ensureDriveFolder(accessToken, 'pages', nbFolderId),
      });
      // The index can be ahead of the file, after writing here during a sync
      if (pgRes && pgRes.data.updatedAt > (pgSync?.syncedUpdatedAt ?? 0)) {
        const unseen = unseenPages.get(nbId) ?? new Map<string, { fileId: string; page: PageData }>();
        unseenPages.set(nbId, unseen.set(pageId, { fileId: pgRes.fileId, page: pgRes.data }));
        continue;
      }
    }
    if (pgSync?.fileId) {
      await trashDriveFile(accessToken, pgSync.fileId);
    } else {
      const nbSync = await getSyncMeta<NotebookSyncRecord>(`nb_sync:${nbId}`);
      if (nbSync?.pagesFolderId) {
        const remoteFile = await findDriveItem(accessToken, {
          name: `${pageId}.json`,
          parentId: nbSync.pagesFolderId,
        });
        if (remoteFile) await trashDriveFile(accessToken, remoteFile.id);
      }
    }
    await deleteSyncMeta(`pg_sync:${pageId}`);
    deletedCount += 1;
  }

  for (const stkId of deletedStickers) {
    const stkSync = await getSyncMeta<StickerSyncRecord>(`stk_sync:${stkId}`);
    if (stkSync?.fileId) {
      await trashDriveFile(accessToken, stkSync.fileId);
    } else {
      const remoteFile = await findDriveItem(accessToken, {
        name: `${stkId}.json`,
        parentId: rootMeta.stickersFolderId,
      });
      if (remoteFile) await trashDriveFile(accessToken, remoteFile.id);
    }
    await deleteSyncMeta(`stk_sync:${stkId}`);
    deletedCount += 1;
  }

  // 6. Merge folders
  const localFolders = await listFolders();
  const mergedFolders = mergeFolders(
    localFolders,
    remoteIndex?.folders ?? [],
    mergedTombstones,
  );
  if (!areFoldersEqual(localFolders, mergedFolders)) {
    await applyRemoteFolders(mergedFolders);
    downloadedCount += 1;
  }
  const foldersDifferFromRemote = !areFoldersEqual(
    remoteIndex?.folders ?? [],
    mergedFolders,
  );

  // 7. Reconcile notebooks & pages incrementally
  const localNotebooks = await listNotebooks();
  const localNbMap = new Map(localNotebooks.map((nb) => [nb.id, nb]));
  const remoteManifests = remoteIndex?.notebooks ?? {};
  const allNotebookIds = new Set([
    ...localNbMap.keys(),
    ...Object.keys(remoteManifests),
  ]);

  let remoteNeedsIndexUpdate = foldersDifferFromRemote || uploadedCount > 0 || deletedCount > 0;

  for (const nbId of allNotebookIds) {
    const localNb = localNbMap.get(nbId);
    const remoteManifest = remoteManifests[nbId];
    const unseen = unseenPages.get(nbId);

    // Skip tombstoned notebook unless local has a newer recreation
    const nbDeletedAt = mergedTombstones.notebooks[nbId] ?? 0;
    if (
      nbDeletedAt > 0 &&
      (!localNb || localNb.updatedAt <= nbDeletedAt) &&
      (!remoteManifest || remoteManifest.updatedAt <= nbDeletedAt)
    ) {
      continue;
    }

    // 7a. Remote-only notebook -> download meta, source.pdf (if any), and pages
    if (!localNb && remoteManifest) {
      const nbFolderId = await ensureDriveFolder(
        accessToken,
        nbId,
        rootMeta.notebooksFolderId,
      );
      const remoteMetaRes = await downloadJsonWithFallback<NotebookMeta>(accessToken, {
        name: 'meta.json',
        parentId: nbFolderId,
      });
      if (!remoteMetaRes) {
        continue;
      }

      const cleanMeta = mergeNotebookMeta(
        remoteMetaRes.data,
        remoteMetaRes.data,
        mergedTombstones.pages,
        (pageId) => remoteManifest.pages[pageId]?.updatedAt ?? 0,
      );
      // If the sync stops halfway, these pages look blank but are not
      await savePagesToFetch(nbId, Object.keys(remoteManifest.pages));
      await applyRemoteNotebookMeta(cleanMeta);
      await fetchMissingAssets(collectNotebookAssetIds(cleanMeta));
      downloadedCount += 1;

      const nbSync: NotebookSyncRecord = {
        folderId: nbFolderId,
        metaFileId: remoteMetaRes.fileId,
        syncedMetaUpdatedAt: cleanMeta.updatedAt,
        pdfSynced: false,
      };

      if (cleanMeta.hasSourcePdf) {
        const pdfEntry = await findDriveItem(accessToken, {
          name: 'source.pdf',
          parentId: nbFolderId,
        });
        if (pdfEntry) {
          const pdfBlob = await downloadDriveBlobFile(accessToken, pdfEntry.id);
          await applyRemotePdfBlob(nbId, pdfBlob, cleanMeta.updatedAt);
          nbSync.pdfFileId = pdfEntry.id;
          nbSync.pdfSynced = true;
          downloadedCount += 1;
        }
      }

      const remotePageEntries = Object.entries(remoteManifest.pages);
      if (remotePageEntries.length > 0) {
        const pagesFolder = await findDriveItem(accessToken, {
          name: 'pages',
          parentId: nbFolderId,
        });
        if (pagesFolder) {
          nbSync.pagesFolderId = pagesFolder.id;
          for (const [pageId, pageManifest] of remotePageEntries) {
            const pageTomb = mergedTombstones.pages[pageId];
            if (pageTomb && pageTomb.deletedAt >= pageManifest.updatedAt) {
              continue;
            }
            const pgRes = await downloadJsonWithFallback<PageData>(accessToken, {
              name: `${pageId}.json`,
              parentId: pagesFolder.id,
            });
            if (pgRes) {
              const normalizedPage: PageData = {
                ...pgRes.data,
                elements: Array.isArray(pgRes.data.elements) ? pgRes.data.elements : [],
              };
              await applyRemotePageData(normalizedPage);
              await fetchMissingAssets(collectAssetIds(normalizedPage));
              await setSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`, {
                fileId: pgRes.fileId,
                notebookId: nbId,
                syncedRevision: normalizedPage.revision,
                syncedUpdatedAt: normalizedPage.updatedAt,
              });
              downloadedCount += 1;
            }
          }
        }
      }

      await setSyncMeta<NotebookSyncRecord>(`nb_sync:${nbId}`, nbSync);
      await savePagesToFetch(nbId, []);
      continue;
    }

    if (!localNb) continue;

    // 7b. Existing local notebook -> incremental meta + binary PDF (once) + per-page sync
    let nbSync = await getSyncMeta<NotebookSyncRecord>(`nb_sync:${nbId}`);
    let effectiveNb: NotebookMeta = localNb;
    let nbSyncDirty = false;

    const localMetaChanged =
      !nbSync ||
      dirtyMetaNbs.has(nbId) ||
      localNb.updatedAt > nbSync.syncedMetaUpdatedAt;
    const remoteMetaChanged = Boolean(
      remoteManifest &&
        (!nbSync || unseen || remoteManifest.updatedAt > nbSync.syncedMetaUpdatedAt),
    );

    const getOrEnsureNbFolderId = async (): Promise<string> => {
      if (nbSync?.folderId) {
        const valid = await verifyDriveItemExists(accessToken, nbSync.folderId);
        if (valid) return nbSync.folderId;
      }
      const id = await ensureDriveFolder(
        accessToken,
        nbId,
        rootMeta.notebooksFolderId,
      );
      nbSync = {
        folderId: id,
        pagesFolderId: undefined,
        metaFileId: undefined,
        pdfFileId: undefined,
        syncedMetaUpdatedAt: 0,
        pdfSynced: false,
      };
      nbSyncDirty = true;
      return id;
    };

    // When pages were last written, to tell "deleted" from "written on after the deletion"
    const localEditTimes = new Map<string, number>();
    for (const p of await listAllPagesForNotebook(nbId)) localEditTimes.set(p.pageId, p.updatedAt);
    const pageEditedAt = (pageId: string): number =>
      unseen?.has(pageId)
        ? Infinity
        : Math.max(localEditTimes.get(pageId) ?? 0, remoteManifest?.pages[pageId]?.updatedAt ?? 0);
    // If the sync stops halfway, these pages look blank but are not
    await savePagesToFetch(
      nbId,
      Object.entries(remoteManifest?.pages ?? {}).flatMap(([pageId, { updatedAt }]) =>
        !localEditTimes.has(pageId) &&
        (unseen?.has(pageId) || updatedAt > (mergedTombstones.pages[pageId]?.deletedAt ?? 0))
          ? [pageId]
          : [],
      ),
    );

    if (remoteMetaChanged) {
      const nbFolderId = await getOrEnsureNbFolderId();
      const remoteMetaRes = await downloadJsonWithFallback<NotebookMeta>(accessToken, {
        fileId: nbSync?.metaFileId,
        name: 'meta.json',
        parentId: nbFolderId,
      });
      if (remoteMetaRes) {
        // Read again: the notebook may have been changed here while downloading
        const latestNb = await getNotebookMeta(nbId);
        if (!latestNb) continue; // deleted here meanwhile
        await addNewDeletions();
        const mergedMeta = mergeNotebookMeta(
          latestNb,
          remoteMetaRes.data,
          mergedTombstones.pages,
          pageEditedAt,
        );
        const changedLocally = JSON.stringify(mergedMeta) !== JSON.stringify(latestNb);
        if (changedLocally) {
          await applyRemoteNotebookMeta(mergedMeta);
          downloadedCount += 1;
        }
        effectiveNb = mergedMeta;

        const changedFromRemote =
          localMetaChanged ||
          JSON.stringify(mergedMeta) !== JSON.stringify(remoteMetaRes.data);
        let finalMetaFileId = remoteMetaRes.fileId;
        if (changedFromRemote) {
          await uploadAssets(collectNotebookAssetIds(mergedMeta));
          finalMetaFileId = await uploadJsonSafe(accessToken, {
            fileId: remoteMetaRes.fileId,
            name: 'meta.json',
            parentId: nbFolderId,
            data: mergedMeta,
          });
          uploadedCount += 1;
          remoteNeedsIndexUpdate = true;
        }
        nbSync = {
          ...(nbSync ?? { folderId: nbFolderId, syncedMetaUpdatedAt: 0, pdfSynced: false }),
          folderId: nbFolderId,
          metaFileId: finalMetaFileId,
          syncedMetaUpdatedAt: mergedMeta.updatedAt,
        };
        nbSyncDirty = true;
      }
    } else if (localMetaChanged || !remoteManifest) {
      const nbFolderId = await getOrEnsureNbFolderId();
      const latestNb = await getNotebookMeta(nbId);
      if (!latestNb) continue; // deleted here meanwhile
      await addNewDeletions();
      const cleanedMeta = mergeNotebookMeta(
        latestNb,
        latestNb,
        mergedTombstones.pages,
        pageEditedAt,
      );
      if (JSON.stringify(cleanedMeta) !== JSON.stringify(latestNb)) {
        await applyRemoteNotebookMeta(cleanedMeta);
      }
      effectiveNb = cleanedMeta;
      await uploadAssets(collectNotebookAssetIds(cleanedMeta));
      const metaFileId = await uploadJsonSafe(accessToken, {
        fileId: nbSync?.metaFileId,
        name: 'meta.json',
        parentId: nbFolderId,
        data: cleanedMeta,
      });
      nbSync = {
        ...(nbSync ?? { folderId: nbFolderId, syncedMetaUpdatedAt: 0, pdfSynced: false }),
        folderId: nbFolderId,
        metaFileId,
        syncedMetaUpdatedAt: cleanedMeta.updatedAt,
      };
      nbSyncDirty = true;
      uploadedCount += 1;
      remoteNeedsIndexUpdate = true;
    }

    for (const [pageId, { fileId, page }] of unseen ?? []) {
      if (!effectiveNb.pages.some((p) => p.pageId === pageId)) continue;
      await restoreRemotePage(page, mergedTombstones.pages[pageId]?.deletedAt ?? 0);
      await setSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`, {
        fileId,
        notebookId: nbId,
        syncedRevision: page.revision,
        syncedUpdatedAt: remoteManifest?.pages[pageId]?.updatedAt ?? page.updatedAt,
      });
      dirtyPages.set(pageId, nbId);
      downloadedCount += 1;
    }

    // PDF binary: upload at most once unless queued dirty, or download if missing locally
    if (effectiveNb.hasSourcePdf) {
      const hasLocalPdf = await hasNotebookPdfBlob(nbId);
      if (hasLocalPdf && (!nbSync?.pdfSynced || dirtyPdfNbs.has(nbId))) {
        const blob = await getNotebookPdfBlob(nbId);
        if (blob) {
          const nbFolderId = await getOrEnsureNbFolderId();
          const pdfFileId = await uploadBinarySafe(accessToken, {
            fileId: nbSync?.pdfFileId,
            name: 'source.pdf',
            parentId: nbFolderId,
            blob,
            mimeType: 'application/pdf',
          });
          nbSync = {
            ...(nbSync ?? { folderId: nbFolderId, syncedMetaUpdatedAt: effectiveNb.updatedAt, pdfSynced: false }),
            folderId: nbFolderId,
            pdfFileId,
            pdfSynced: true,
          };
          nbSyncDirty = true;
          uploadedCount += 1;
        }
      } else if (!hasLocalPdf && remoteManifest?.hasSourcePdf) {
        const nbFolderId = await getOrEnsureNbFolderId();
        const pdfEntry = await findDriveItem(accessToken, {
          name: 'source.pdf',
          parentId: nbFolderId,
        });
        if (pdfEntry) {
          const pdfBlob = await downloadDriveBlobFile(accessToken, pdfEntry.id);
          await applyRemotePdfBlob(nbId, pdfBlob, effectiveNb.updatedAt);
          nbSync = {
            ...(nbSync ?? { folderId: nbFolderId, syncedMetaUpdatedAt: effectiveNb.updatedAt, pdfSynced: false }),
            folderId: nbFolderId,
            pdfFileId: pdfEntry.id,
            pdfSynced: true,
          };
          nbSyncDirty = true;
          downloadedCount += 1;
        }
      }
    }

    // Per-page incremental reconciliation
    const localPages = await listAllPagesForNotebook(nbId);
    await addNewDeletions();
    const localPageMap = new Map(localPages.map((p) => [p.pageId, p]));
    const remotePagesManifest = remoteManifest?.pages ?? {};
    const candidatePageIds = new Set([
      ...localPageMap.keys(),
      ...Object.keys(remotePagesManifest),
    ]);

    const ensurePagesFolderId = async (): Promise<string> => {
      const nbFolderId = await getOrEnsureNbFolderId();
      if (nbSync?.pagesFolderId) {
        const valid = await verifyDriveItemExists(accessToken, nbSync.pagesFolderId);
        if (valid) return nbSync.pagesFolderId;
      }
      const id = await ensureDriveFolder(accessToken, 'pages', nbFolderId);
      nbSync = {
        ...(nbSync ?? { folderId: nbFolderId, syncedMetaUpdatedAt: effectiveNb.updatedAt, pdfSynced: false }),
        folderId: nbFolderId,
        pagesFolderId: id,
      };
      nbSyncDirty = true;
      return id;
    };

    for (const pageId of candidatePageIds) {
      const localPg = localPageMap.get(pageId);
      const remotePgMeta = remotePagesManifest[pageId];
      const pageTomb = mergedTombstones.pages[pageId];
      if (
        pageTomb &&
        pageTomb.deletedAt >= Math.max(localPg?.updatedAt ?? 0, remotePgMeta?.updatedAt ?? 0)
      ) {
        continue;
      }

      const pgSync = await getSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`);
      const localChanged = Boolean(
        localPg &&
          (!pgSync ||
            dirtyPages.has(pageId) ||
            localPg.updatedAt > pgSync.syncedUpdatedAt ||
            !remotePgMeta),
      );
      const remoteChanged = Boolean(
        remotePgMeta && (!pgSync || remotePgMeta.updatedAt > pgSync.syncedUpdatedAt),
      );

      if (!localChanged && !remoteChanged) {
        continue;
      }

      const pagesFolderId = await ensurePagesFolderId();

      if (remoteChanged && !localPg) {
        const pgRes = await downloadJsonWithFallback<PageData>(accessToken, {
          fileId: pgSync?.fileId,
          name: `${pageId}.json`,
          parentId: pagesFolderId,
        });
        if (pgRes) {
          const normalizedPage: PageData = {
            ...pgRes.data,
            elements: Array.isArray(pgRes.data.elements) ? pgRes.data.elements : [],
          };
          await applyRemotePageData(normalizedPage);
          await fetchMissingAssets(collectAssetIds(normalizedPage));
          await setSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`, {
            fileId: pgRes.fileId,
            notebookId: nbId,
            syncedRevision: normalizedPage.revision,
            syncedUpdatedAt: normalizedPage.updatedAt,
          });
          downloadedCount += 1;
        }
        continue;
      }

      if (localChanged && localPg && (!remoteChanged || !remotePgMeta)) {
        const fileId = await uploadJsonSafe(accessToken, {
          fileId: pgSync?.fileId,
          name: `${pageId}.json`,
          parentId: pagesFolderId,
          data: await preparePageForUpload(localPg),
        });
        await setSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`, {
          fileId,
          notebookId: nbId,
          syncedRevision: localPg.revision,
          syncedUpdatedAt: localPg.updatedAt,
        });
        uploadedCount += 1;
        remoteNeedsIndexUpdate = true;
        continue;
      }

      if (localPg && remoteChanged && remotePgMeta) {
        const remotePgRes = await downloadJsonWithFallback<PageData>(accessToken, {
          fileId: pgSync?.fileId,
          name: `${pageId}.json`,
          parentId: pagesFolderId,
        });
        if (!remotePgRes) {
          const fileId = await uploadJsonSafe(accessToken, {
            fileId: pgSync?.fileId,
            name: `${pageId}.json`,
            parentId: pagesFolderId,
            data: await preparePageForUpload(localPg),
          });
          await setSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`, {
            fileId,
            notebookId: nbId,
            syncedRevision: localPg.revision,
            syncedUpdatedAt: localPg.updatedAt,
          });
          uploadedCount += 1;
          remoteNeedsIndexUpdate = true;
          continue;
        }

        const mergeResult = mergePageData(
          localPg,
          remotePgRes.data,
          pgSync?.syncedUpdatedAt ?? 0,
        );
        let finalFileId = remotePgRes.fileId;

        if (mergeResult.outcome === 'remote' || mergeResult.outcome === 'merged') {
          await applyRemotePageData(mergeResult.merged);
          await fetchMissingAssets(collectAssetIds(mergeResult.merged));
          downloadedCount += 1;
        }
        if (mergeResult.hadConflict) {
          mergedConflicts += 1;
        }
        if (mergeResult.outcome === 'local' || mergeResult.outcome === 'merged') {
          finalFileId = await uploadJsonSafe(accessToken, {
            fileId: remotePgRes.fileId,
            name: `${pageId}.json`,
            parentId: pagesFolderId,
            data: await preparePageForUpload(mergeResult.merged),
          });
          uploadedCount += 1;
          remoteNeedsIndexUpdate = true;
        }

        await setSyncMeta<PageSyncRecord>(`pg_sync:${pageId}`, {
          fileId: finalFileId,
          notebookId: nbId,
          syncedRevision: mergeResult.merged.revision,
          syncedUpdatedAt: mergeResult.merged.updatedAt,
        });
      }
    }

    // PDF pieces of new pages, and whatever could not be downloaded earlier
    await fetchMissingAssets(collectNotebookAssetIds(effectiveNb));
    for (const pg of await listAllPagesForNotebook(nbId)) {
      await fetchMissingAssets(collectAssetIds(pg));
    }

    await savePagesToFetch(nbId, []);
    if (nbSyncDirty && nbSync) {
      await setSyncMeta<NotebookSyncRecord>(`nb_sync:${nbId}`, nbSync);
    }
  }

  // 8. Reconcile custom stickers
  const localStickers = await listAllCustomStickers();
  const localStickerMap = new Map(localStickers.map((s) => [s.id, s]));
  const remoteStickers = remoteIndex?.stickers ?? {};
  const allStickerIds = new Set([
    ...localStickerMap.keys(),
    ...Object.keys(remoteStickers),
  ]);

  for (const stkId of allStickerIds) {
    const localStk = localStickerMap.get(stkId);
    const remoteStk = remoteStickers[stkId];
    const tombTs = mergedTombstones.stickers[stkId] ?? 0;
    if (
      tombTs > 0 &&
      (!localStk || localStk.createdAt <= tombTs) &&
      (!remoteStk || remoteStk.createdAt <= tombTs)
    ) {
      continue;
    }

    const stkSync = await getSyncMeta<StickerSyncRecord>(`stk_sync:${stkId}`);
    if (remoteStk && (!localStk || stickerVersion(remoteStk) > stickerVersion(localStk))) {
      const stkRes = await downloadJsonWithFallback<StickerItem>(accessToken, {
        fileId: stkSync?.fileId,
        name: `${stkId}.json`,
        parentId: rootMeta.stickersFolderId,
      });
      if (stkRes && (!localStk || stickerVersion(stkRes.data) > stickerVersion(localStk))) {
        await applyRemoteCustomSticker(stkRes.data);
        await setSyncMeta<StickerSyncRecord>(`stk_sync:${stkId}`, {
          fileId: stkRes.fileId,
          syncedCreatedAt: stkRes.data.createdAt,
          syncedVersion: stickerVersion(stkRes.data),
        });
        downloadedCount += 1;
        continue;
      }
    }

    if (localStk) {
      const version = stickerVersion(localStk);
      if (
        !stkSync ||
        dirtyStickers.has(stkId) ||
        version > (stkSync.syncedVersion ?? stkSync.syncedCreatedAt) ||
        !remoteStk
      ) {
        const fileId = await uploadJsonSafe(accessToken, {
          fileId: stkSync?.fileId,
          name: `${stkId}.json`,
          parentId: rootMeta.stickersFolderId,
          data: localStk,
        });
        await setSyncMeta<StickerSyncRecord>(`stk_sync:${stkId}`, {
          fileId,
          syncedCreatedAt: localStk.createdAt,
          syncedVersion: version,
        });
        uploadedCount += 1;
        remoteNeedsIndexUpdate = true;
      }
    }
  }

  // 9. Persist tombstones & converge syncote-index.json
  mergedTombstones = await updateSyncTombstones((current) => mergeTombstones(current, mergedTombstones));

  const finalFolders = await listFolders();
  const finalNotebooks = await listNotebooks();
  const finalCustomStickers = await listAllCustomStickers();

  const convergedManifests: Record<string, SyncoteRemoteNotebookManifest> = {};
  for (const nb of finalNotebooks) {
    const nbPages = await listAllPagesForNotebook(nb.id);
    const pageMap: Record<string, { revision: number; updatedAt: number }> = {};
    for (const pg of nbPages) {
      pageMap[pg.pageId] = { revision: pg.revision, updatedAt: pg.updatedAt };
    }
    convergedManifests[nb.id] = {
      id: nb.id,
      updatedAt: nb.updatedAt,
      hasSourcePdf: nb.hasSourcePdf,
      pages: pageMap,
    };
  }

  const convergedStickers: SyncoteRemoteIndex['stickers'] = {};
  for (const st of finalCustomStickers) {
    convergedStickers[st.id] = {
      id: st.id,
      createdAt: st.createdAt,
      ...(st.updatedAt ? { updatedAt: st.updatedAt } : {}),
    };
  }

  const baseRemoteIndex = remoteIndex ?? emptyRemoteIndex();
  const convergedIndex: SyncoteRemoteIndex = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    updatedAt: Math.max(Date.now(), baseRemoteIndex.updatedAt),
    folders: finalFolders,
    notebooks: convergedManifests,
    stickers: convergedStickers,
    tombstones: mergedTombstones,
  };

  if (
    !remoteIndex ||
    indexDirty ||
    remoteNeedsIndexUpdate ||
    JSON.stringify(baseRemoteIndex.notebooks) !== JSON.stringify(convergedManifests) ||
    JSON.stringify(baseRemoteIndex.stickers) !== JSON.stringify(convergedStickers) ||
    JSON.stringify(baseRemoteIndex.tombstones) !== JSON.stringify(mergedTombstones)
  ) {
    rootMeta.indexFileId = await uploadJsonSafe(accessToken, {
      fileId: rootMeta.indexFileId,
      name: 'syncote-index.json',
      parentId: rootMeta.rootFolderId,
      data: convergedIndex,
    });
    uploadedCount += 1;
  }

  // 10. Drain only queue items unchanged since snapshot
  const currentQueue = await listSyncQueue();
  const processedIds = currentQueue
    .filter((item) => {
      const snapTs = queueSnapshotTs.get(item.id);
      return snapTs !== undefined && item.updatedAt <= snapTs;
    })
    .map((item) => item.id);
  await removeSyncQueueItems(processedIds);

  const lastSyncedAt = Date.now();
  rootMeta.lastSyncedAt = lastSyncedAt;
  await setSyncMeta<DriveRootMeta>(DRIVE_ROOT_META_KEY, rootMeta);

  // Also ensure active notebook cache stays warm for caller checks
  void (finalNotebooks.length > 0 ? getNotebookMeta(finalNotebooks[0].id) : undefined);

  return {
    uploadedCount,
    downloadedCount: downloadedCount + assetsDownloaded,
    mergedConflicts,
    deletedCount,
    lastSyncedAt,
  };
}

export function runIncrementalSync(accessToken: string): Promise<SyncRunResult> {
  if (syncInFlightPromise) {
    return syncInFlightPromise;
  }
  syncInFlightPromise = executeIncrementalSync(accessToken).finally(() => {
    syncInFlightPromise = null;
  });
  return syncInFlightPromise;
}
