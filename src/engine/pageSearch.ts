import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import type { PageData, PageElement, PageRef } from '../types/schema.ts';

/**
 * Notebook search: PDF text (pdf.js text layer) + text/checklist boxes.
 * Matching ignores whitespace and case, so Korean PDFs that place every glyph as
 * its own text item ("오 늘") still match "오늘", and "to do" matches "todo".
 */

/** Normalised page rectangle (0..1 of the displayed page), optionally rotated about its centre */
export interface SearchRect {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
}

export interface SearchHit {
  pageId: string;
  pageIndex: number;
  source: 'pdf' | 'text';
  elementId?: string;
  /** Text around the match; `before` + `match` + `after` */
  before: string;
  match: string;
  after: string;
  rects: SearchRect[];
}

interface CompactText {
  compact: string;
  /** compact index → original index */
  map: number[];
}

export function normalizeSearchText(s: string): string {
  return s.normalize('NFC').toLowerCase();
}

/**
 * Whitespace-free, lowercased copy of the raw text with a map back to raw indices.
 * Built per UTF-16 unit (no normalisation) so indices stay exact; the query is tried in
 * both NFC and NFD so decomposed Hangul in a PDF still matches typed input.
 */
function compactOf(text: string): CompactText {
  let compact = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    const lower = ch.toLowerCase();
    compact += lower.length === 1 ? lower : ch;
    map.push(i);
  }
  return { compact, map };
}

export function compactQuery(query: string): string {
  return normalizeSearchText(query).replace(/\s+/g, '');
}

/** Non-overlapping matches as [start, end) ranges in the ORIGINAL text */
export function findMatchRanges(text: string, query: string, max = 50): [number, number][] {
  const nfc = compactQuery(query);
  if (!nfc || !text) return [];
  const variants = Array.from(new Set([nfc, nfc.normalize('NFD')]));
  const { compact, map } = compactOf(text);
  const out: [number, number][] = [];
  let from = 0;
  while (out.length < max) {
    let at = -1;
    let qLen = 0;
    for (const q of variants) {
      const i = compact.indexOf(q, from);
      if (i >= 0 && (at < 0 || i < at)) {
        at = i;
        qLen = q.length;
      }
    }
    if (at < 0) break;
    out.push([map[at], map[at + qLen - 1] + 1]);
    from = at + qLen;
  }
  return out;
}

export function buildSnippet(
  text: string,
  start: number,
  end: number,
  radius = 22,
): { before: string; match: string; after: string } {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const bStart = Math.max(0, start - radius);
  const aEnd = Math.min(text.length, end + radius);
  return {
    before: (bStart > 0 ? '…' : '') + flat(text.slice(bStart, start)).trimStart(),
    match: flat(text.slice(start, end)),
    after: flat(text.slice(end, aEnd)).trimEnd() + (aEnd < text.length ? '…' : ''),
  };
}

// ---------------------------------------------------------------------------
// Text boxes

export function elementSearchText(el: PageElement): string | null {
  if (el.kind !== 'text') return null;
  if (el.mode === 'checklist') return el.checklist.map((c) => c.text).join('\n');
  return el.text;
}

// ---------------------------------------------------------------------------
// PDF text index

export interface PdfTextItemSpan {
  start: number;
  end: number;
  rect: SearchRect;
}

export interface PdfPageTextIndex {
  text: string;
  items: PdfTextItemSpan[];
}

interface RawTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

/**
 * Builds the searchable text of one PDF page and where each text item sits, in the
 * same normalised (rotated) page space that links and elements use.
 */
export function buildPdfPageTextIndex(
  rawItems: RawTextItem[],
  toViewport: (x: number, y: number) => [number, number],
  viewportW: number,
  viewportH: number,
): PdfPageTextIndex {
  let text = '';
  const items: PdfTextItemSpan[] = [];
  for (const it of rawItems) {
    const str = typeof it.str === 'string' ? it.str : '';
    if (str && it.transform && it.transform.length >= 6) {
      const [a, b, , , e, f] = it.transform;
      const fontH = Math.hypot(it.transform[2], it.transform[3]) || it.height || 0;
      const width = it.width ?? 0;
      // Baseline direction for (rare) rotated text
      const len = Math.hypot(a, b) || 1;
      const dx = a / len;
      const dy = b / len;
      const corners: [number, number][] = [
        [e, f - fontH * 0.2],
        [e + dx * width, f + dy * width - fontH * 0.2],
        [e - dy * fontH, f + dx * fontH],
        [e + dx * width - dy * fontH, f + dy * width + dx * fontH],
      ].map(([x, y]) => toViewport(x, y));
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      const rect: SearchRect = {
        x: clamp01(left / viewportW),
        y: clamp01(top / viewportH),
        w: clamp01((Math.max(...xs) - left) / viewportW),
        h: clamp01((Math.max(...ys) - top) / viewportH),
      };
      items.push({ start: text.length, end: text.length + str.length, rect });
      text += str;
    }
    if (it.hasEOL) text += '\n';
  }
  return { text, items };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

/** Rectangles covering text[start, end), one per text item (partial items cut proportionally) */
export function rectsForRange(index: PdfPageTextIndex, start: number, end: number): SearchRect[] {
  const out: SearchRect[] = [];
  for (const it of index.items) {
    if (it.end <= start || it.start >= end) continue;
    const len = Math.max(1, it.end - it.start);
    const f0 = (Math.max(start, it.start) - it.start) / len;
    const f1 = (Math.min(end, it.end) - it.start) / len;
    const horizontal = it.rect.w >= it.rect.h * 0.5;
    out.push(
      horizontal
        ? { x: it.rect.x + it.rect.w * f0, y: it.rect.y, w: it.rect.w * (f1 - f0), h: it.rect.h }
        : { x: it.rect.x, y: it.rect.y + it.rect.h * f0, w: it.rect.w, h: it.rect.h * (f1 - f0) },
    );
  }
  return mergeAdjacent(out);
}

/** Joins boxes on the same line that touch, so a match split over glyph items reads as one mark */
function mergeAdjacent(rects: SearchRect[]): SearchRect[] {
  const out: SearchRect[] = [];
  for (const r of rects) {
    const last = out[out.length - 1];
    if (
      last &&
      Math.abs(last.y - r.y) < Math.max(last.h, r.h) * 0.5 &&
      r.x <= last.x + last.w + Math.max(last.h, r.h) * 0.6 &&
      r.x >= last.x
    ) {
      const right = Math.max(last.x + last.w, r.x + r.w);
      const top = Math.min(last.y, r.y);
      const bottom = Math.max(last.y + last.h, r.y + r.h);
      last.w = right - last.x;
      last.y = top;
      last.h = bottom - top;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

const pdfIndexCache = new WeakMap<PDFDocumentProxy, Map<string, Promise<PdfPageTextIndex>>>();

export function getPdfPageTextIndex(
  pdfDoc: PDFDocumentProxy,
  pdfPageNumber: number,
  extraRotation: number,
): Promise<PdfPageTextIndex> {
  let perDoc = pdfIndexCache.get(pdfDoc);
  if (!perDoc) {
    perDoc = new Map();
    pdfIndexCache.set(pdfDoc, perDoc);
  }
  const key = `${pdfPageNumber}:${extraRotation}`;
  const cached = perDoc.get(key);
  if (cached) return cached;
  const job = (async () => {
    const page = await pdfDoc.getPage(pdfPageNumber);
    const viewport = page.getViewport({
      scale: 1,
      rotation: (page.rotate + extraRotation) % 360,
    });
    const content = await page.getTextContent();
    return buildPdfPageTextIndex(
      content.items as RawTextItem[],
      (x, y) => viewport.convertToViewportPoint(x, y) as [number, number],
      viewport.width,
      viewport.height,
    );
  })();
  perDoc.set(key, job);
  // A failed page is retried next time rather than cached as broken
  job.catch(() => perDoc?.delete(key));
  return job;
}

// ---------------------------------------------------------------------------
// Whole-notebook search

export const MAX_SEARCH_HITS = 200;

export function searchTextElements(
  pages: PageRef[],
  pagesData: Record<string, PageData | undefined>,
  query: string,
  limit = MAX_SEARCH_HITS,
): SearchHit[] {
  const hits: SearchHit[] = [];
  if (!compactQuery(query)) return hits;
  pages.forEach((page, pageIndex) => {
    for (const el of pagesData[page.pageId]?.elements ?? []) {
      if (hits.length >= limit) return;
      const text = elementSearchText(el);
      if (!text || el.kind !== 'text') continue;
      const ranges = findMatchRanges(text, query, 1);
      if (ranges.length === 0) continue;
      const [s, e] = ranges[0];
      hits.push({
        pageId: page.pageId,
        pageIndex,
        source: 'text',
        elementId: el.id,
        ...buildSnippet(text, s, e),
        rects: [{ x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation || undefined }],
      });
    }
  });
  return hits;
}

export function searchPdfPageIndex(
  index: PdfPageTextIndex,
  page: PageRef,
  pageIndex: number,
  query: string,
  limit = 20,
): SearchHit[] {
  return findMatchRanges(index.text, query, limit).map(([s, e]) => ({
    pageId: page.pageId,
    pageIndex,
    source: 'pdf' as const,
    ...buildSnippet(index.text, s, e),
    rects: rectsForRange(index, s, e),
  }));
}
