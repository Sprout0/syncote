import type { PageElement, Stroke } from '../types/schema.ts';
import { channelStorageKey } from '../utils/appChannel.ts';
import { createId } from '../utils/pageOps.ts';

/**
 * Saving a page takes a moment (the database works in the background), and the app can end in
 * that moment: reloaded, closed, or stopped by the tablet. Until a change is in the database, it
 * is therefore also written here, at once. What is still here at the next start is saved then.
 */
export interface UnsavedChanges {
  notebookId: string;
  pageId: string;
  /** New and changed items only */
  strokes: Stroke[];
  elements: PageElement[];
  deletedIds: Record<string, number>;
}

const PREFIX = channelStorageKey('syncote_unsaved_v1:');
/** Two tabs may have the same page open */
const TAB = createId('tab');
/** localStorage is small and slow with big values: larger changes only go to the database */
const MAX_POINTS = 4000;
const MAX_LENGTH = 300_000;

const keyOf = (pageId: string) => `${PREFIX}${pageId}:${TAB}`;

/**
 * @param since when the first change that is not in the database yet was made
 * @returns whether all of the change is safe here
 */
export function noteUnsaved(
  page: { notebookId: string; pageId: string; strokes: Stroke[]; elements: PageElement[]; deletedIds?: Record<string, number> },
  since: number,
): boolean {
  const isNew = (it: { updatedAt?: number }) => (it.updatedAt ?? 0) >= since;
  const strokes = page.strokes.filter(isNew);
  if (strokes.reduce((n, s) => n + s.points.length, 0) > MAX_POINTS) return false;
  const changedElements = page.elements.filter(isNew);
  const elements = changedElements.flatMap((el): PageElement[] => {
    if (!('dataUrl' in el) || !el.dataUrl) return [el];
    // The picture itself is in the database already, unless it was only just added
    return 'assetId' in el && el.assetId ? [{ ...el, dataUrl: '' } as PageElement] : [];
  });
  const deletedIds = Object.fromEntries(
    Object.entries(page.deletedIds ?? {}).filter(([, at]) => at >= since),
  );
  const changes: UnsavedChanges = {
    notebookId: page.notebookId,
    pageId: page.pageId,
    strokes,
    elements,
    deletedIds,
  };
  try {
    const text = JSON.stringify(changes);
    if (text.length > MAX_LENGTH) return false;
    localStorage.setItem(keyOf(page.pageId), text);
    return elements.length === changedElements.length;
  } catch {
    // No room or not allowed: the database save still follows
    return false;
  }
}

export function forgetUnsaved(pageId: string): void {
  try {
    localStorage.removeItem(keyOf(pageId));
  } catch {
    // Nothing was written either
  }
}

/** What earlier runs of the app could not save, each with a way to remove it */
export function readUnsaved(): { changes: UnsavedChanges | null; remove: () => void }[] {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(
      (k): k is string => Boolean(k?.startsWith(PREFIX)),
    );
    return keys.map((key) => {
      const text = localStorage.getItem(key);
      return {
        changes: parse(text),
        // Another tab may have written more meanwhile
        remove: () => {
          if (localStorage.getItem(key) === text) localStorage.removeItem(key);
        },
      };
    });
  } catch {
    return [];
  }
}

function parse(text: string | null): UnsavedChanges | null {
  try {
    const v = JSON.parse(text ?? '') as UnsavedChanges;
    const ok = v.pageId && v.notebookId && Array.isArray(v.strokes) && Array.isArray(v.elements);
    return ok ? { ...v, deletedIds: v.deletedIds ?? {} } : null;
  } catch {
    return null;
  }
}
