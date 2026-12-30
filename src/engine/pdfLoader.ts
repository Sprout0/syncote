import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist/types/src/display/api';
import type {
  PdfInspectResult,
  PdfLinkAnnotation,
  PdfOutlineItem,
} from '../types/schema.ts';

if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

const documentCache = new Map<string, PDFDocumentProxy>();
const loadingCache = new Map<string, Promise<PDFDocumentProxy>>();
const activeRenderTasks = new WeakMap<HTMLCanvasElement, RenderTask>();
/** Newest drawing request per canvas: older ones stop when they notice */
const renderRequests = new WeakMap<HTMLCanvasElement, object>();

/** Stop drawing into a canvas (its page left the screen) */
export function cancelPdfRender(canvas: HTMLCanvasElement): void {
  renderRequests.delete(canvas);
  try {
    activeRenderTasks.get(canvas)?.cancel();
  } catch {
    // Ignore already settled tasks
  }
  activeRenderTasks.delete(canvas);
}

/** One worker for all PDF pieces: a notebook can have many of them, each only a few pages */
let pieceWorker: pdfjsLib.PDFWorker | null = null;

export const pdfPieceKey = (assetId: string): string => `piece:${assetId}`;

/** @param notebookId cache key: a notebook id, or `pdfPieceKey(assetId)` */
export async function loadPdfDocument(notebookId: string, blob: Blob): Promise<PDFDocumentProxy> {
  const existing = documentCache.get(notebookId);
  if (existing) return existing;

  const inflight = loadingCache.get(notebookId);
  if (inflight) return inflight;

  const taskPromise = (async () => {
    const buffer = await blob.arrayBuffer();
    const data = new Uint8Array(buffer);
    const isPiece = notebookId.startsWith(pdfPieceKey(''));
    if (isPiece) pieceWorker ??= new pdfjsLib.PDFWorker();
    const loadingTask = pdfjsLib.getDocument({
      data,
      useSystemFonts: true,
      ...(isPiece && pieceWorker ? { worker: pieceWorker } : {}),
    });
    const doc = await loadingTask.promise;
    documentCache.set(notebookId, doc);
    loadingCache.delete(notebookId);
    return doc;
  })();

  loadingCache.set(notebookId, taskPromise);
  try {
    return await taskPromise;
  } catch (err) {
    loadingCache.delete(notebookId);
    throw err;
  }
}

export async function releasePdfDocument(notebookId: string): Promise<void> {
  loadingCache.delete(notebookId);
  const doc = documentCache.get(notebookId);
  if (doc) {
    documentCache.delete(notebookId);
    try {
      await doc.loadingTask.destroy();
    } catch {
      // Ignore cleanup errors on already-destroyed workers
    }
  }
}

async function resolveDestToPdfPageNumber(
  pdfDoc: PDFDocumentProxy,
  dest: string | unknown[] | null | undefined,
): Promise<number | undefined> {
  if (!dest) return undefined;
  let destArray: unknown[] | null = null;

  if (typeof dest === 'string') {
    try {
      destArray = await pdfDoc.getDestination(dest);
    } catch {
      destArray = null;
    }
  } else if (Array.isArray(dest)) {
    destArray = dest;
  }

  if (!destArray || destArray.length === 0) return undefined;
  const target = destArray[0];
  if (typeof target === 'number') {
    return target + 1;
  }
  if (target && typeof target === 'object' && 'num' in target && 'gen' in target) {
    try {
      const idx = await pdfDoc.getPageIndex(target as { num: number; gen: number });
      return idx + 1;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function extractPdfOutline(pdfDoc: PDFDocumentProxy): Promise<PdfOutlineItem[]> {
  try {
    const rawOutline = await pdfDoc.getOutline();
    if (!rawOutline || rawOutline.length === 0) return [];

    const flat: PdfOutlineItem[] = [];
    let counter = 0;

    const walk = async (
      nodes: typeof rawOutline,
      level: number,
    ): Promise<void> => {
      for (const node of nodes) {
        counter += 1;
        const pageNum = await resolveDestToPdfPageNumber(pdfDoc, node.dest);
        if (pageNum) {
          flat.push({
            id: `out_${counter}`,
            title: node.title || `Page ${pageNum}`,
            targetPdfPageNumber: pageNum,
            level,
          });
        }
        if (Array.isArray(node.items) && node.items.length > 0) {
          await walk(node.items, level + 1);
        }
      }
    };

    await walk(rawOutline, 0);
    return flat;
  } catch {
    return [];
  }
}

export async function inspectPdfBlob(blob: Blob): Promise<PdfInspectResult> {
  const buffer = await blob.arrayBuffer();
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
  });
  const doc = await loadingTask.promise;

  try {
    const pages: { pdfPageNumber: number; widthPt: number; heightPt: number }[] = [];
    let firstPageThumbnailDataUrl: string | undefined;

    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      pages.push({
        pdfPageNumber: p,
        widthPt: vp.width,
        heightPt: vp.height,
      });

      if (p === 1 && typeof document !== 'undefined') {
        try {
          const targetWidth = 320;
          const thumbScale = targetWidth / vp.width;
          const thumbVp = page.getViewport({ scale: thumbScale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(thumbVp.width));
          canvas.height = Math.max(1, Math.round(thumbVp.height));
          await page.render({ canvas, viewport: thumbVp }).promise;
          firstPageThumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.82);
        } catch {
          // Thumbnail failure should never abort PDF import
        }
      }
    }

    const outline = await extractPdfOutline(doc);
    return {
      pageCount: doc.numPages,
      pages,
      outline,
      firstPageThumbnailDataUrl,
    };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

export async function renderPdfPageToCanvas(
  pdfDoc: PDFDocumentProxy,
  pdfPageNumber: number,
  canvas: HTMLCanvasElement,
  cssWidth: number,
  extraRotation: 0 | 90 | 180 | 270,
  dpr: number,
): Promise<PDFPageProxy> {
  cancelPdfRender(canvas);
  const request = {};
  renderRequests.set(canvas, request);

  const page = await pdfDoc.getPage(pdfPageNumber);
  if (renderRequests.get(canvas) !== request) return page;
  const totalRotation = (page.rotate + extraRotation) % 360;
  const baseVp = page.getViewport({ scale: 1, rotation: totalRotation });
  const safeWidth = Math.max(40, cssWidth);
  const scale = (safeWidth / baseVp.width) * Math.max(1, dpr);
  const viewport = page.getViewport({ scale, rotation: totalRotation });

  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));

  const renderTask = page.render({
    canvas,
    viewport,
  });
  activeRenderTasks.set(canvas, renderTask);

  try {
    await renderTask.promise;
  } catch (err: unknown) {
    if (
      err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name: string }).name === 'RenderingCancelledException'
    ) {
      return page;
    }
    throw err;
  } finally {
    if (activeRenderTasks.get(canvas) === renderTask) {
      activeRenderTasks.delete(canvas);
    }
  }

  return page;
}

export async function extractPdfLinks(
  pdfDoc: PDFDocumentProxy,
  pdfPageNumber: number,
  extraRotation: 0 | 90 | 180 | 270,
): Promise<PdfLinkAnnotation[]> {
  const page = await pdfDoc.getPage(pdfPageNumber);
  const totalRotation = (page.rotate + extraRotation) % 360;
  const viewport = page.getViewport({ scale: 1, rotation: totalRotation });
  const annotations = await page.getAnnotations({ intent: 'display' });

  const links: PdfLinkAnnotation[] = [];
  let idx = 0;

  for (const raw of annotations) {
    const annot = raw as {
      id?: string;
      subtype?: string;
      rect?: [number, number, number, number];
      dest?: string | unknown[] | null;
      url?: string;
    };
    if (annot.subtype !== 'Link' || !annot.rect || annot.rect.length !== 4) {
      continue;
    }

    const [x1, y1] = viewport.convertToViewportPoint(annot.rect[0], annot.rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(annot.rect[2], annot.rect[3]);
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    const top = Math.min(y1, y2);
    const bottom = Math.max(y1, y2);

    const x = Math.max(0, Math.min(1, left / viewport.width));
    const y = Math.max(0, Math.min(1, top / viewport.height));
    const w = Math.max(0, Math.min(1 - x, (right - left) / viewport.width));
    const h = Math.max(0, Math.min(1 - y, (bottom - top) / viewport.height));

    if (w <= 0.002 || h <= 0.002) continue;

    let targetPdfPageNumber: number | undefined;
    if (annot.dest) {
      targetPdfPageNumber = await resolveDestToPdfPageNumber(pdfDoc, annot.dest);
    }

    let safeUrl: string | undefined;
    if (!targetPdfPageNumber && typeof annot.url === 'string') {
      try {
        const parsed = new URL(annot.url);
        if (
          parsed.protocol === 'http:' ||
          parsed.protocol === 'https:' ||
          parsed.protocol === 'mailto:'
        ) {
          safeUrl = parsed.toString();
        }
      } catch {
        safeUrl = undefined;
      }
    }

    if (!targetPdfPageNumber && !safeUrl) continue;

    idx += 1;
    links.push({
      id: annot.id || `lnk_${pdfPageNumber}_${idx}`,
      x,
      y,
      w,
      h,
      targetPdfPageNumber,
      url: safeUrl,
    });
  }

  return links;
}
