import type { NotebookChangedAt, NotebookMeta, PageRef } from '../types/schema.ts';

/** Notebook fields that merge one by one between devices (the later change of each wins) */
export const MERGED_FIELDS = [
  'title',
  'folderId',
  'tags',
  'favorite',
  'isPrimaryDiary',
  'coverColor',
  'viewMode',
  'trashedAt',
  'thumbnailDataUrl',
] as const satisfies readonly (keyof NotebookChangedAt)[];

const same = (a: unknown, b: unknown): boolean => a === b || stableStringify(a) === stableStringify(b);

/** JSON with sorted keys and no undefined values, for comparing content */
export function stableStringify(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          )
        : v,
    ) ?? 'undefined'
  );
}

/** Adds "when was this changed" times to a patch, only for what really changes */
export function stampNotebookPatch(
  prev: NotebookMeta,
  patch: Partial<NotebookMeta>,
  now: number,
): Partial<NotebookMeta> {
  const changedAt: NotebookChangedAt = { ...prev.changedAt };
  for (const field of [...MERGED_FIELDS, 'dateMap'] as const) {
    if (field in patch && !same(patch[field], prev[field])) changedAt[field] = now;
  }
  let pages = patch.pages;
  if (pages) {
    const before = new Map(prev.pages.map((p) => [p.pageId, p]));
    // Order or set of pages changed (insert, move, delete)
    if (!same(pages.map((p) => p.pageId), prev.pages.map((p) => p.pageId))) changedAt.pages = now;
    // Bookmark, rotation… of a single page
    pages = pages.map((p) => {
      const old = before.get(p.pageId);
      return old && old !== p && !same(old, p) ? { ...p, changedAt: now } : p;
    });
  }
  return {
    ...patch,
    ...(pages ? { pages } : {}),
    ...(Object.keys(changedAt).length > 0 ? { changedAt } : {}),
  };
}

/** Adds the pages only `extra` has to `base`, each right after the page it followed there */
export function mergePageOrder(base: PageRef[], extra: PageRef[]): PageRef[] {
  const out = base.slice();
  const have = new Set(base.map((p) => p.pageId));
  let previous: string | null = null;
  for (const page of extra) {
    if (!have.has(page.pageId)) {
      const at = previous === null ? 0 : out.findIndex((p) => p.pageId === previous) + 1;
      out.splice(at, 0, page);
      have.add(page.pageId);
    }
    previous = page.pageId;
  }
  return out;
}
