import type {
  Folder,
  NotebookMeta,
  PageData,
  PageElement,
  PageRef,
  Stroke,
  SyncTombstones,
} from '../types/schema.ts';
import { mergeTracker, sanitizeTracker } from '../engine/tracker.ts';
import { filterDeleted, mergeDeletedIds } from '../engine/pageChanges.ts';

function mergeTimestampMaps(
  a: Record<string, number>,
  b: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = { ...a };
  for (const [k, ts] of Object.entries(b)) {
    if (!(k in out) || ts > out[k]) {
      out[k] = ts;
    }
  }
  return out;
}

export function mergeTombstones(local: SyncTombstones, remote: SyncTombstones): SyncTombstones {
  const mergedPages: Record<string, { notebookId: string; deletedAt: number }> = {
    ...local.pages,
  };
  for (const [pageId, rec] of Object.entries(remote.pages)) {
    const existing = mergedPages[pageId];
    if (!existing || rec.deletedAt > existing.deletedAt) {
      mergedPages[pageId] = rec;
    }
  }
  return {
    folders: mergeTimestampMaps(local.folders, remote.folders),
    notebooks: mergeTimestampMaps(local.notebooks, remote.notebooks),
    pages: mergedPages,
    stickers: mergeTimestampMaps(local.stickers, remote.stickers),
  };
}

export function mergeFolders(
  local: Folder[],
  remote: Folder[],
  tombstones: SyncTombstones,
): Folder[] {
  const byId = new Map<string, Folder>();

  const consider = (f: Folder) => {
    const deletedAt = tombstones.folders[f.id] ?? 0;
    if (deletedAt >= f.updatedAt) return;
    const prev = byId.get(f.id);
    if (!prev || f.updatedAt > prev.updatedAt) {
      byId.set(f.id, f);
    }
  };

  for (const f of remote) consider(f);
  for (const f of local) consider(f);

  return Array.from(byId.values()).sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

export function mergeNotebookMeta(
  local: NotebookMeta,
  remote: NotebookMeta,
  deletedPages: Record<string, { notebookId: string; deletedAt: number }>,
): NotebookMeta {
  const remoteWins = remote.updatedAt > local.updatedAt;
  const primary = remoteWins ? remote : local;
  const secondary = remoteWins ? local : remote;

  const seenPageIds = new Set<string>();
  const mergedPages: PageRef[] = [];

  const isDeletedAfter = (pgId: string, sideUpdatedAt: number): boolean => {
    const tomb = deletedPages[pgId];
    return Boolean(tomb && tomb.deletedAt >= sideUpdatedAt);
  };

  for (const pg of primary.pages) {
    if (isDeletedAfter(pg.pageId, primary.updatedAt) || seenPageIds.has(pg.pageId)) continue;
    seenPageIds.add(pg.pageId);
    mergedPages.push(pg);
  }
  for (const pg of secondary.pages) {
    if (isDeletedAfter(pg.pageId, secondary.updatedAt) || seenPageIds.has(pg.pageId)) continue;
    seenPageIds.add(pg.pageId);
    mergedPages.push(pg);
  }

  const rawDateMap: Record<string, string> = {
    ...secondary.dateMap,
    ...primary.dateMap,
  };
  const dateMap: Record<string, string> = {};
  for (const [dateKey, pageId] of Object.entries(rawDateMap)) {
    if (seenPageIds.has(pageId)) {
      dateMap[dateKey] = pageId;
    }
  }

  const lastOpenedPageId =
    primary.lastOpenedPageId && seenPageIds.has(primary.lastOpenedPageId)
      ? primary.lastOpenedPageId
      : secondary.lastOpenedPageId && seenPageIds.has(secondary.lastOpenedPageId)
        ? secondary.lastOpenedPageId
        : mergedPages[0]?.pageId;

  const addedFromSecondary = mergedPages.length > primary.pages.length;
  // Tracker cells merge one by one, so ticks made on two devices both survive
  const tracker = mergeTracker(
    sanitizeTracker(primary.tracker),
    sanitizeTracker(secondary.tracker),
  );
  return {
    ...primary,
    ...(tracker ? { tracker } : {}),
    ...(primary.diaryTemplate || secondary.diaryTemplate
      ? { diaryTemplate: primary.diaryTemplate ?? secondary.diaryTemplate }
      : {}),
    pages: mergedPages,
    dateMap,
    lastOpenedPageId,
    thumbnailDataUrl: primary.thumbnailDataUrl || secondary.thumbnailDataUrl,
    hasSourcePdf: primary.hasSourcePdf || secondary.hasSourcePdf,
    updatedAt: addedFromSecondary
      ? Math.max(local.updatedAt, remote.updatedAt, Date.now())
      : Math.max(local.updatedAt, remote.updatedAt),
  };
}

function mergeById<T extends { id: string; updatedAt?: number }>(
  localItems: T[],
  remoteItems: T[],
  localPageUpdatedAt: number,
  remotePageUpdatedAt: number,
): T[] {
  const byId = new Map<string, { item: T; order: number; ts: number }>();
  let order = 0;

  for (const item of localItems) {
    byId.set(item.id, {
      item,
      order: order++,
      ts: item.updatedAt ?? localPageUpdatedAt,
    });
  }

  for (const item of remoteItems) {
    const remoteTs = item.updatedAt ?? remotePageUpdatedAt;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, { item, order: order++, ts: remoteTs });
    } else if (remoteTs > prev.ts) {
      byId.set(item.id, { item, order: prev.order, ts: remoteTs });
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.item);
}

function pagesEqual(a: PageData, b: PageData): boolean {
  const aEls = a.elements ?? [];
  const bEls = b.elements ?? [];
  if (a.strokes.length !== b.strokes.length || aEls.length !== bEls.length) {
    return false;
  }
  return (
    JSON.stringify(a.strokes) === JSON.stringify(b.strokes) &&
    JSON.stringify(aEls) === JSON.stringify(bEls)
  );
}

export interface PageMergeResult {
  merged: PageData;
  outcome: 'unchanged' | 'local' | 'remote' | 'merged';
  hadConflict: boolean;
}

export function mergePageData(
  local: PageData,
  remote: PageData,
  lastSyncedUpdatedAt: number,
): PageMergeResult {
  const localElements = Array.isArray(local.elements) ? local.elements : [];
  const remoteElements = Array.isArray(remote.elements) ? remote.elements : [];
  // Deletion records always travel with the winner so later merges still honour them
  const deletedIds = mergeDeletedIds(local.deletedIds, remote.deletedIds);
  const withDeleted = (page: PageData): PageData =>
    Object.keys(deletedIds).length > 0 ? { ...page, deletedIds } : page;

  const localChanged = local.updatedAt > lastSyncedUpdatedAt;
  const remoteChanged = remote.updatedAt > lastSyncedUpdatedAt;

  if (!localChanged && !remoteChanged) {
    if (remote.updatedAt > local.updatedAt && !pagesEqual(local, remote)) {
      return {
        merged: withDeleted({ ...remote, elements: remoteElements }),
        outcome: 'remote',
        hadConflict: false,
      };
    }
    return { merged: { ...local, elements: localElements }, outcome: 'unchanged', hadConflict: false };
  }

  if (localChanged && !remoteChanged) {
    return {
      merged: withDeleted({ ...local, elements: localElements }),
      outcome: 'local',
      hadConflict: false,
    };
  }

  if (!localChanged && remoteChanged) {
    return {
      merged: withDeleted({ ...remote, elements: remoteElements }),
      outcome: 'remote',
      hadConflict: false,
    };
  }

  if (pagesEqual(local, remote)) {
    const newer = remote.updatedAt > local.updatedAt ? remote : local;
    return {
      merged: withDeleted({
        ...newer,
        elements: Array.isArray(newer.elements) ? newer.elements : [],
      }),
      outcome: remote.updatedAt > local.updatedAt ? 'remote' : 'local',
      hadConflict: false,
    };
  }

  // Concurrent offline edits on both devices: keep every item either side still has, newest
  // version per id, then drop items that were deleted after their last edit on either device.
  // Items without updatedAt (written before per-item stamping) lose against a deletion record.
  const mergedStrokes = filterDeleted(
    mergeById<Stroke>(local.strokes, remote.strokes, local.updatedAt, remote.updatedAt),
    deletedIds,
    0,
  );
  const mergedElements = filterDeleted(
    mergeById<PageElement>(localElements, remoteElements, local.updatedAt, remote.updatedAt),
    deletedIds,
    0,
  );

  return {
    merged: {
      schemaVersion: Math.max(local.schemaVersion, remote.schemaVersion),
      pageId: local.pageId,
      notebookId: local.notebookId,
      revision: Math.max(local.revision, remote.revision) + 1,
      updatedAt: Math.max(local.updatedAt, remote.updatedAt, Date.now()),
      strokes: mergedStrokes,
      elements: mergedElements,
      ...(Object.keys(deletedIds).length > 0 ? { deletedIds } : {}),
    },
    outcome: 'merged',
    hadConflict: true,
  };
}
