import type {
  Folder,
  NotebookChangedAt,
  NotebookMeta,
  PageData,
  PageElement,
  PageRef,
  Stroke,
  SyncTombstones,
} from '../types/schema.ts';
import { mergeTracker, sanitizeTracker } from '../engine/tracker.ts';
import { filterDeleted, mergeDeletedIds } from '../engine/pageChanges.ts';
import { MERGED_FIELDS, mergePageOrder, stableStringify } from '../engine/notebookChanges.ts';

/** When a sticker last changed; the later one wins between devices */
export const stickerVersion = (s: { createdAt: number; updatedAt?: number }): number => s.updatedAt ?? s.createdAt;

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

/**
 * Merges the notebook info of two devices field by field (later change wins).
 * `pageEditedAt` = when a page's content was last written, on either device: a page deleted on one
 * device survives only if it was written on (or restored) after the deletion.
 */
export function mergeNotebookMeta(
  local: NotebookMeta,
  remote: NotebookMeta,
  deletedPages: Record<string, { notebookId: string; deletedAt: number }>,
  pageEditedAt: (pageId: string) => number = () => 0,
): NotebookMeta {
  const remoteWins = remote.updatedAt > local.updatedAt;
  const primary = remoteWins ? remote : local;
  const secondary = remoteWins ? local : remote;
  /** Side whose value of this field is newer (same or unknown age → the more recently used side) */
  const newerFor = (field: keyof NotebookChangedAt): NotebookMeta =>
    (secondary.changedAt?.[field] ?? 0) > (primary.changedAt?.[field] ?? 0) ? secondary : primary;

  const orderFrom = newerFor('pages');
  const other = orderFrom === primary ? secondary : primary;
  const primaryRefs = new Map(primary.pages.map((p) => [p.pageId, p]));
  const secondaryRefs = new Map(secondary.pages.map((p) => [p.pageId, p]));
  const seenPageIds = new Set<string>();
  const mergedPages: PageRef[] = [];
  for (const { pageId } of mergePageOrder(orderFrom.pages, other.pages)) {
    if (seenPageIds.has(pageId)) continue;
    const a = primaryRefs.get(pageId);
    const b = secondaryRefs.get(pageId);
    const ref = a && b ? ((b.changedAt ?? 0) > (a.changedAt ?? 0) ? b : a) : (a ?? b)!;
    const tomb = deletedPages[pageId];
    if (tomb && tomb.deletedAt >= Math.max(ref.changedAt ?? 0, pageEditedAt(pageId))) continue;
    seenPageIds.add(pageId);
    mergedPages.push(ref);
  }

  const datesFrom = newerFor('dateMap');
  const dateMap: Record<string, string> = {};
  for (const side of [datesFrom, datesFrom === primary ? secondary : primary]) {
    for (const [dateKey, pageId] of Object.entries(side.dateMap)) {
      if (!(dateKey in dateMap) && seenPageIds.has(pageId)) dateMap[dateKey] = pageId;
    }
  }

  const lastOpenedPageId =
    primary.lastOpenedPageId && seenPageIds.has(primary.lastOpenedPageId)
      ? primary.lastOpenedPageId
      : secondary.lastOpenedPageId && seenPageIds.has(secondary.lastOpenedPageId)
        ? secondary.lastOpenedPageId
        : mergedPages[0]?.pageId;

  // Tracker cells merge one by one, so ticks made on two devices both survive
  const tracker = mergeTracker(
    sanitizeTracker(primary.tracker),
    sanitizeTracker(secondary.tracker),
  );
  const changedAt = mergeTimestampMaps(
    { ...primary.changedAt } as Record<string, number>,
    { ...secondary.changedAt } as Record<string, number>,
  ) as NotebookChangedAt;

  const merged: NotebookMeta = {
    ...primary,
    ...Object.fromEntries(MERGED_FIELDS.map((field) => [field, newerFor(field)[field]])),
    ...(tracker ? { tracker } : {}),
    ...(primary.diaryTemplate || secondary.diaryTemplate
      ? { diaryTemplate: primary.diaryTemplate ?? secondary.diaryTemplate }
      : {}),
    pages: mergedPages,
    dateMap,
    lastOpenedPageId,
    thumbnailDataUrl:
      newerFor('thumbnailDataUrl').thumbnailDataUrl ||
      primary.thumbnailDataUrl ||
      secondary.thumbnailDataUrl,
    hasSourcePdf: primary.hasSourcePdf || secondary.hasSourcePdf,
    updatedAt: primary.updatedAt,
    ...(Object.keys(changedAt).length > 0 ? { changedAt } : {}),
  };
  // Something came from the older side: must look newer than both, or the other device
  // (which already has primary.updatedAt) would never download it
  if (primary !== secondary && stableStringify(merged) !== stableStringify(primary)) {
    merged.updatedAt = Math.max(primary.updatedAt + 1, Date.now());
  }
  return merged;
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

/**
 * `mine` is about to replace `stored`. If the stored page holds changes that `mine` was made
 * without (from another tab, or from a sync that ran meanwhile), returns both together;
 * null if there are none, the usual case.
 */
export function addUnseenChanges(mine: PageData, stored: PageData): PageData | null {
  const erasedHere = mine.deletedIds ?? {};
  const erasedThere = stored.deletedIds ?? {};
  const hasUnseen = (own: { id: string; updatedAt?: number }[], other: { id: string; updatedAt?: number }[]) => {
    const ownById = new Map(own.map((it) => [it.id, it]));
    return (
      other.some((it) => {
        const at = it.updatedAt ?? 0;
        const same = ownById.get(it.id);
        return same ? at > (same.updatedAt ?? 0) : !(it.id in erasedHere) || at > erasedHere[it.id];
      }) || own.some((it) => it.id in erasedThere && erasedThere[it.id] >= (it.updatedAt ?? 0))
    );
  };
  if (!hasUnseen(mine.strokes, stored.strokes) && !hasUnseen(mine.elements ?? [], stored.elements ?? [])) {
    return null;
  }
  // An item without a time counts as old, so that a dated change of it wins
  const { merged } = mergePageData({ ...mine, updatedAt: 1 }, { ...stored, updatedAt: 1 }, 0);
  return { ...merged, updatedAt: Math.max(mine.updatedAt, stored.updatedAt) };
}
