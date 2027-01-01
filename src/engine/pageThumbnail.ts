import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import type { PageData, PageElement, PageRef, StickerElement } from '../types/schema.ts';
import { drawTrackerBlock, type TrackerNotebook } from './trackerRender.ts';
import { getEffectivePageDimensionsPt } from '../utils/pageOps.ts';
import { getElementOpacity, splitElementsByLayer } from './elementOrder.ts';
import { renderStrokeToCanvas } from './inkRenderer.ts';
import { pageSignature } from './notebookTabs.ts';
import { renderPaperTemplateToCanvas } from './paperTemplates.ts';
import { renderPdfPageToCanvas } from './pdfLoader.ts';

/**
 * Small page previews (page drawer grid, library cover): background (PDF or paper) +
 * below-ink elements + handwriting + above-ink elements, drawn into a canvas and kept as
 * a JPEG data URL. Only visible pages are rendered, two at a time, and a page is redrawn
 * only when its content key changes.
 */

export const THUMB_WIDTH = 220;

/** Tracker blocks show notebook-level records: their stamp changes when any record does */
export function trackerStamp(data: PageData | undefined, nb: TrackerNotebook | undefined): string {
  if (!nb || !data?.elements?.some((e) => e.kind === 'tracker')) return '';
  const t = nb.tracker;
  let latest = 0;
  for (const e of Object.values(t?.entries ?? {})) latest = Math.max(latest, e.t);
  for (const h of t?.habits ?? []) latest = Math.max(latest, h.updatedAt);
  const dates = Object.keys(nb.dateMap).filter((d) => nb.dateMap[d] === data.pageId).sort();
  return `tr${latest}:${t?.moodColors?.t ?? 0}:${dates[0] ?? ''}`;
}

/** Changes whenever anything that shows in the preview changes */
export function thumbnailKey(
  page: PageRef,
  data: PageData | undefined,
  hasPdf: boolean,
  nb?: TrackerNotebook,
): string {
  return [
    page.sourceType,
    page.pdfPageNumber ?? '',
    page.pdfAssetId ?? '',
    page.template ?? '',
    page.paperColor ?? '',
    page.rotation,
    page.widthPt,
    page.heightPt,
    hasPdf ? 'pdf' : 'nopdf',
    pageSignature(data),
    trackerStamp(data, nb),
  ].join('/');
}

export function thumbnailSize(page: PageRef, width = THUMB_WIDTH): { w: number; h: number } {
  const { widthPt, heightPt } = getEffectivePageDimensionsPt(page);
  const w = Math.round(width);
  return { w, h: Math.max(1, Math.round((w * heightPt) / Math.max(1, widthPt))) };
}

// ---------------------------------------------------------------------------
// Element drawing (also used by tests through a recording context)

export type ImageLoader = (src: string) => Promise<CanvasImageSource | null>;

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

export const loadImageForThumbnail: ImageLoader = (src) => {
  const cached = imageCache.get(src);
  if (cached) return cached;
  const job = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  imageCache.set(src, job);
  if (imageCache.size > 120) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  return job;
};

function naturalSize(img: CanvasImageSource): { w: number; h: number } {
  const anyImg = img as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
  return {
    w: anyImg.naturalWidth || Number(anyImg.width) || 1,
    h: anyImg.naturalHeight || Number(anyImg.height) || 1,
  };
}

async function drawElement(
  ctx: CanvasRenderingContext2D,
  el: PageElement,
  w: number,
  h: number,
  loadImage: ImageLoader,
  tracker?: { nb: TrackerNotebook; pageId: string },
): Promise<void> {
  if (el.kind === 'link') return; // invisible tap area
  if (el.kind === 'tracker' && !tracker) return;
  const bx = el.x * w;
  const by = el.y * h;
  const bw = el.w * w;
  const bh = el.h * h;
  ctx.save();
  ctx.globalAlpha = getElementOpacity(el);
  ctx.translate(bx + bw / 2, by + bh / 2);
  if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
  ctx.translate(-bw / 2, -bh / 2);

  if (el.kind === 'tracker') {
    if (tracker) drawTrackerBlock(ctx, el, tracker.nb, tracker.pageId, bw, bh);
  } else if (el.kind === 'tape') {
    ctx.globalAlpha *= el.revealed ? 0.22 : 0.9;
    ctx.fillStyle = el.color;
    ctx.fillRect(0, 0, bw, bh);
  } else if (el.kind === 'image' || (el.kind === 'sticker' && el.stickerKind === 'image')) {
    const src = el.dataUrl;
    const img = src ? await loadImage(src) : null;
    if (img) {
      // object-fit: contain
      const n = naturalSize(img);
      const scale = Math.min(bw / n.w, bh / n.h);
      const dw = n.w * scale;
      const dh = n.h * scale;
      ctx.drawImage(img, (bw - dw) / 2, (bh - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = 'rgba(120,120,120,0.18)';
      ctx.fillRect(0, 0, bw, bh);
    }
  } else if (el.kind === 'sticker') {
    // Vector sticker: strokes are normalised to the sticker box
    for (const st of (el as StickerElement).strokes ?? []) {
      renderStrokeToCanvas(ctx, st, bw, bh);
    }
  } else if (el.kind === 'text') {
    if (el.backgroundColor && el.backgroundColor !== 'transparent') {
      ctx.fillStyle = el.backgroundColor;
      ctx.fillRect(0, 0, bw, bh);
    }
    const fontPx = Math.max(3, (el.fontSize / 1000) * w);
    ctx.fillStyle = el.color;
    ctx.font = `${el.bold ? 700 : 400} ${fontPx}px sans-serif`;
    ctx.textBaseline = 'top';
    const lines =
      el.mode === 'checklist'
        ? el.checklist.map((c) => `${c.checked ? '☑' : '☐'} ${c.text}`)
        : el.text.split('\n');
    const lineH = fontPx * 1.3;
    for (let i = 0; i < lines.length && (i + 1) * lineH <= bh + lineH * 0.5; i += 1) {
      ctx.fillText(lines[i], 2, i * lineH + 1, Math.max(1, bw - 4));
    }
  }
  ctx.restore();
}

/** Draws everything above the background, in the same order the editor shows it */
export async function drawPageContent(
  ctx: CanvasRenderingContext2D,
  data: PageData | undefined,
  w: number,
  h: number,
  loadImage: ImageLoader = loadImageForThumbnail,
  nb?: TrackerNotebook,
): Promise<void> {
  if (!data) return;
  const tracker = nb ? { nb, pageId: data.pageId } : undefined;
  const { below, above } = splitElementsByLayer(data.elements ?? []);
  for (const el of below) await drawElement(ctx, el, w, h, loadImage, tracker);
  for (const stroke of data.strokes) renderStrokeToCanvas(ctx, stroke, w, h);
  for (const el of above) await drawElement(ctx, el, w, h, loadImage, tracker);
}

export async function renderPageThumbnail(
  page: PageRef,
  data: PageData | undefined,
  pdfDoc: PDFDocumentProxy | null,
  width = THUMB_WIDTH,
  nb?: TrackerNotebook,
): Promise<string | null> {
  const canvas = document.createElement('canvas');
  let { w, h } = thumbnailSize(page, width);
  if (page.sourceType === 'pdf' && pdfDoc && page.pdfPageNumber) {
    await renderPdfPageToCanvas(pdfDoc, page.pdfPageNumber, canvas, w, page.rotation, 1);
    w = canvas.width;
    h = canvas.height;
  } else {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  if (!(page.sourceType === 'pdf' && pdfDoc)) {
    renderPaperTemplateToCanvas(ctx, page.template ?? 'blank', w, h, page.paperColor, true);
  }
  await drawPageContent(ctx, data, w, h, loadImageForThumbnail, nb);
  try {
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Cache + render queue

interface CacheEntry {
  key: string;
  url: string | null;
}

const MAX_CACHE = 400;
const cache = new Map<string, CacheEntry>();
const listeners = new Set<() => void>();
const queue: { pageId: string; key: string; run: () => Promise<string | null> }[] = [];
const queued = new Set<string>();
let running = 0;
const MAX_PARALLEL = 2;

function emit(): void {
  for (const l of listeners) l();
}

export function subscribeThumbnails(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Cached preview for this exact content, or the previous one (shown while redrawing) */
export function getCachedThumbnail(pageId: string, key: string): { url: string | null; fresh: boolean } {
  const entry = cache.get(pageId);
  if (!entry) return { url: null, fresh: false };
  return { url: entry.url, fresh: entry.key === key };
}

function pump(): void {
  while (running < MAX_PARALLEL && queue.length > 0) {
    const job = queue.shift()!;
    queued.delete(`${job.pageId}|${job.key}`);
    if (cache.get(job.pageId)?.key === job.key) continue;
    running += 1;
    void job
      .run()
      .catch(() => null)
      .then((url) => {
        cache.delete(job.pageId);
        cache.set(job.pageId, { key: job.key, url });
        while (cache.size > MAX_CACHE) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
        running -= 1;
        emit();
        pump();
      });
  }
}

export function requestThumbnail(
  page: PageRef,
  data: PageData | undefined,
  pdfDoc: PDFDocumentProxy | null,
  renderer: typeof renderPageThumbnail = renderPageThumbnail,
  nb?: TrackerNotebook,
): void {
  const key = thumbnailKey(page, data, Boolean(pdfDoc), nb);
  if (cache.get(page.pageId)?.key === key) return;
  const id = `${page.pageId}|${key}`;
  if (queued.has(id)) return;
  queued.add(id);
  queue.push({ pageId: page.pageId, key, run: () => renderer(page, data, pdfDoc, THUMB_WIDTH, nb) });
  pump();
}

/** Forget queued work (e.g. the drawer closed) — finished previews stay cached */
export function clearThumbnailQueue(): void {
  queue.length = 0;
  queued.clear();
}

export function resetThumbnailCacheForTests(): void {
  clearThumbnailQueue();
  cache.clear();
  running = 0;
}
