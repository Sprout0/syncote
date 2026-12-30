import type { PageElement, Stroke } from '../types/schema.ts';

/** Deletion records older than this are dropped (devices offline longer may resurrect items). */
export const DELETED_ID_RETENTION_MS = 120 * 24 * 60 * 60 * 1000;
/** Hard cap on deletion records kept per page (most recent first). */
export const MAX_DELETED_IDS_PER_PAGE = 4000;
/** …but never one this recent: the page may not be saved yet, and saving needs it (addUnseenChanges) */
const KEEP_DELETED_IDS_MS = 60 * 1000;

interface Identified {
  id: string;
  updatedAt?: number;
}

export interface StampedPageContent {
  strokes: Stroke[];
  elements: PageElement[];
  deletedIds: Record<string, number>;
}

export function pruneDeletedIds(
  deletedIds: Record<string, number> | undefined,
  now: number,
): Record<string, number> {
  if (!deletedIds) return {};
  const entries = Object.entries(deletedIds).filter(
    ([, ts]) => Number.isFinite(ts) && now - ts <= DELETED_ID_RETENTION_MS,
  );
  if (entries.length > MAX_DELETED_IDS_PER_PAGE) {
    entries.sort((a, b) => b[1] - a[1]);
    const recent = entries.findIndex(([, ts]) => now - ts > KEEP_DELETED_IDS_MS);
    entries.length = Math.max(MAX_DELETED_IDS_PER_PAGE, recent < 0 ? entries.length : recent);
  }
  return Object.fromEntries(entries);
}

function stampList<T extends Identified>(
  prevItems: T[],
  nextItems: T[],
  deletedIds: Record<string, number>,
  now: number,
): T[] {
  const prevById = new Map(prevItems.map((it) => [it.id, it]));
  const nextIds = new Set<string>();
  const out = nextItems.map((it) => {
    nextIds.add(it.id);
    const prev = prevById.get(it.id);
    if (prev === it) return it; // untouched
    if (!prev && it.id in deletedIds) {
      // Restored after deletion (undo / paste of the same id): newer than its deletion record
      delete deletedIds[it.id];
      return { ...it, updatedAt: now };
    }
    // New or modified item
    return it.updatedAt === now ? it : { ...it, updatedAt: now };
  });
  for (const prev of prevItems) {
    if (!nextIds.has(prev.id)) deletedIds[prev.id] = now;
  }
  return out;
}

/**
 * Diff a page edit against the previous content: stamp `updatedAt` on new/changed strokes and
 * elements and record deletions, so concurrent edits from two devices can be merged per item.
 */
export function stampPageChanges(
  prev: { strokes?: Stroke[]; elements?: PageElement[]; deletedIds?: Record<string, number> } | undefined,
  nextStrokes: Stroke[],
  nextElements: PageElement[],
  now: number = Date.now(),
): StampedPageContent {
  const deletedIds = pruneDeletedIds(prev?.deletedIds, now);
  const strokes = stampList(prev?.strokes ?? [], nextStrokes, deletedIds, now);
  const elements = stampList(prev?.elements ?? [], nextElements, deletedIds, now);
  return { strokes, elements, deletedIds };
}

/** Union of two deletion-record maps keeping the latest timestamp per id. */
export function mergeDeletedIds(
  a: Record<string, number> | undefined,
  b: Record<string, number> | undefined,
  now: number = Date.now(),
): Record<string, number> {
  const out: Record<string, number> = { ...(a ?? {}) };
  for (const [id, ts] of Object.entries(b ?? {})) {
    if (!(id in out) || ts > out[id]) out[id] = ts;
  }
  return pruneDeletedIds(out, now);
}

/** Drop items whose deletion record is at least as new as their last edit. */
export function filterDeleted<T extends Identified>(
  items: T[],
  deletedIds: Record<string, number>,
  fallbackUpdatedAt: number,
): T[] {
  return items.filter((it) => {
    const deletedAt = deletedIds[it.id];
    if (deletedAt === undefined) return true;
    return (it.updatedAt ?? fallbackUpdatedAt) > deletedAt;
  });
}
