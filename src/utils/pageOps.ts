import type { PageRef, PaperTemplate, StrokePoint } from '../types/schema.ts';

export function createId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return `${prefix}_${time}_${rand}`;
}

export function getTodayDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function clampNormalized(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function normalizePointToPage(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  pressure: number,
  startTimeMs: number,
  nowMs: number = performance.now(),
): StrokePoint {
  const safeW = rect.width > 0 ? rect.width : 1;
  const safeH = rect.height > 0 ? rect.height : 1;
  const clampedP = Number.isFinite(pressure) && pressure > 0 ? Math.max(0.05, Math.min(1, pressure)) : 0.5;
  return {
    x: clampNormalized((clientX - rect.left) / safeW),
    y: clampNormalized((clientY - rect.top) / safeH),
    p: clampedP,
    t: Math.max(0, Math.round(nowMs - startTimeMs)),
  };
}

export function rotateClockwise(rotation: 0 | 90 | 180 | 270): 0 | 90 | 180 | 270 {
  switch (rotation) {
    case 0:
      return 90;
    case 90:
      return 180;
    case 180:
      return 270;
    case 270:
      return 0;
  }
}

export function reorderPages(pages: PageRef[], fromIndex: number, toIndex: number): PageRef[] {
  if (
    fromIndex < 0 ||
    fromIndex >= pages.length ||
    toIndex < 0 ||
    toIndex >= pages.length ||
    fromIndex === toIndex
  ) {
    return pages.slice();
  }
  const next = pages.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/** A place among a notebook's pages */
export type PagePosition = { at: 'start' } | { at: 'end' } | { at: 'after'; pageId: string };

export function insertPagesAt(pages: PageRef[], added: PageRef[], position: PagePosition): PageRef[] {
  let index = position.at === 'start' ? 0 : pages.length;
  if (position.at === 'after') {
    const found = pages.findIndex((p) => p.pageId === position.pageId);
    if (found >= 0) index = found + 1;
  }
  return [...pages.slice(0, index), ...added, ...pages.slice(index)];
}

/** Moves pages to a place in their own notebook; they keep their order */
export function movePagesWithin(pages: PageRef[], pageIds: string[], position: PagePosition): PageRef[] {
  const ids = new Set(pageIds);
  const moved = pages.filter((p) => ids.has(p.pageId));
  const rest = pages.filter((p) => !ids.has(p.pageId));
  if (position.at === 'after' && ids.has(position.pageId)) {
    // After a page that moves too: where that page was
    const before = pages
      .slice(0, pages.findIndex((p) => p.pageId === position.pageId))
      .findLast((p) => !ids.has(p.pageId));
    return insertPagesAt(rest, moved, before ? { at: 'after', pageId: before.pageId } : { at: 'start' });
  }
  return insertPagesAt(rest, moved, position);
}

export function createTemplatePageRef(
  template: PaperTemplate,
  widthPt = 595.28,
  heightPt = 841.89,
  paperColor = '#fcfbf8',
): PageRef {
  return {
    pageId: createId('pg'),
    sourceType: 'template',
    template,
    paperColor,
    widthPt,
    heightPt,
    rotation: 0,
    bookmarked: false,
  };
}

export function insertTemplatePageAfter(
  pages: PageRef[],
  afterIndex: number,
  template: PaperTemplate,
  fallbackWidthPt = 595.28,
  fallbackHeightPt = 841.89,
): { pages: PageRef[]; inserted: PageRef } {
  const reference = pages[afterIndex] ?? pages[pages.length - 1];
  const widthPt = reference ? reference.widthPt : fallbackWidthPt;
  const heightPt = reference ? reference.heightPt : fallbackHeightPt;
  const inserted = createTemplatePageRef(template, widthPt, heightPt);
  const next = pages.slice();
  const insertAt = Math.max(0, Math.min(next.length, afterIndex + 1));
  next.splice(insertAt, 0, inserted);
  return { pages: next, inserted };
}

export function duplicatePageRef(pages: PageRef[], index: number): { pages: PageRef[]; duplicated: PageRef | null } {
  const original = pages[index];
  if (!original) return { pages: pages.slice(), duplicated: null };
  const duplicated: PageRef = {
    ...original,
    pageId: createId('pg'),
    bookmarked: false,
  };
  const next = pages.slice();
  next.splice(index + 1, 0, duplicated);
  return { pages: next, duplicated };
}

export function getEffectivePageDimensionsPt(page: PageRef): { widthPt: number; heightPt: number } {
  if (page.rotation === 90 || page.rotation === 270) {
    return { widthPt: page.heightPt, heightPt: page.widthPt };
  }
  return { widthPt: page.widthPt, heightPt: page.heightPt };
}

export function sanitizeExternalUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function getTrashRemainingDays(trashedAt: number, now: number = Date.now()): number {
  const elapsedDays = Math.floor(Math.max(0, now - trashedAt) / (24 * 60 * 60 * 1000));
  return Math.max(0, TRASH_RETENTION_DAYS - elapsedDays);
}

/** Do both pages show the same PDF (the notebook's source PDF, or the same PDF piece)? */
export function samePdfSource(a: PageRef, b: PageRef): boolean {
  return a.sourceType === 'pdf' && b.sourceType === 'pdf' && (a.pdfAssetId ?? '') === (b.pdfAssetId ?? '');
}

/**
 * Index of the page showing a PDF page number, or -1. A link opens pages of the PDF it is in:
 * pass its page as `from`. Without `from` the number belongs to the notebook's source PDF.
 */
export function findPdfPageIndex(pages: PageRef[], pdfPageNumber: number, from?: PageRef): number {
  return pages.findIndex(
    (p) =>
      p.sourceType === 'pdf' &&
      p.pdfPageNumber === pdfPageNumber &&
      (from ? samePdfSource(p, from) : !p.pdfAssetId),
  );
}

export function getPageSummaryLabel(page: PageRef, index: number): string {
  // The number inside a PDF piece says nothing about the original
  if (page.pdfAssetId) return `${index + 1}쪽 (PDF)`;
  if (page.sourceType === 'pdf') {
    return `${index + 1}쪽 (PDF p.${page.pdfPageNumber ?? index + 1})`;
  }
  return `${index + 1}쪽 (${page.template ?? 'blank'})`;
}
