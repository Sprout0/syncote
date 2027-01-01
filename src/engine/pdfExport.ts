import {
  BlendMode,
  PDFArray,
  PDFDocument,
  PDFName,
  degrees,
  rgb,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import type {
  MaskingTapeElement,
  NotebookMeta,
  PageData,
  PageElement,
  StickerElement,
  Stroke,
  TextElement,
  TrackerElement,
} from '../types/schema.ts';
import { getEffectivePageDimensionsPt } from '../utils/pageOps.ts';
import { canvasHasTransparency } from './imageOptimize.ts';
import { getStrokeSvgPath } from './inkRenderer.ts';
import { drawPaperTemplateToPdfPage } from './paperTemplatesPdf.ts';
import { getElementOpacity, splitElementsByLayer } from './elementOrder.ts';
import { copySourcePages, reconnectLinks } from './pdfSourcePages.ts';
import { drawTrackerBlock, type TrackerNotebook } from './trackerRender.ts';

function hexToPdfRgb(hex: string) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return rgb(
    Number.isFinite(r) ? r : 0.1,
    Number.isFinite(g) ? g : 0.1,
    Number.isFinite(b) ? b : 0.1,
  );
}

export function getSvgOriginAndRotation(
  box: { x: number; y: number; width: number; height: number },
  totalRot: number,
) {
  const normRot = ((totalRot % 360) + 360) % 360;
  switch (normRot) {
    case 90:
      return { x: box.x, y: box.y, rotate: degrees(90) };
    case 180:
      return { x: box.x + box.width, y: box.y, rotate: degrees(180) };
    case 270:
      return { x: box.x + box.width, y: box.y + box.height, rotate: degrees(270) };
    case 0:
    default:
      return { x: box.x, y: box.y + box.height, rotate: degrees(0) };
  }
}

function dataUrlToBytes(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(0, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+)/i);
  const mime = mimeMatch ? mimeMatch[1].toLowerCase() : 'application/octet-stream';

  if (header.includes(';base64')) {
    const bin = atob(payload);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return { mime, bytes: out };
  }
  const decoded = decodeURIComponent(payload);
  return { mime, bytes: new TextEncoder().encode(decoded) };
}

async function rasterizeDataUrlForPdf(
  dataUrl: string,
): Promise<{ kind: 'png' | 'jpeg'; bytes: Uint8Array } | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = Math.max(1, img.naturalWidth || 240);
        const h = Math.max(1, img.naturalHeight || 240);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const hasAlpha = canvasHasTransparency(canvas);
        if (!hasAlpha) {
          const jpgData = canvas.toDataURL('image/jpeg', 0.88);
          const parsedJpg = dataUrlToBytes(jpgData);
          if (parsedJpg && parsedJpg.mime.includes('jpeg')) {
            resolve({ kind: 'jpeg', bytes: parsedJpg.bytes });
            return;
          }
        }
        const pngData = canvas.toDataURL('image/png');
        const parsedPng = dataUrlToBytes(pngData);
        resolve(parsedPng ? { kind: 'png', bytes: parsedPng.bytes } : null);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

async function embedDataUrlImage(doc: PDFDocument, dataUrl: string): Promise<PDFImage | null> {
  const parsed = dataUrlToBytes(dataUrl);
  if (!parsed) return null;
  try {
    if (parsed.mime === 'image/png') {
      return await doc.embedPng(parsed.bytes);
    }
    if (parsed.mime === 'image/jpeg' || parsed.mime === 'image/jpg') {
      return await doc.embedJpg(parsed.bytes);
    }
    const rasterized = await rasterizeDataUrlForPdf(dataUrl);
    if (rasterized) {
      return rasterized.kind === 'jpeg'
        ? await doc.embedJpg(rasterized.bytes)
        : await doc.embedPng(rasterized.bytes);
    }
  } catch {
    return null;
  }
  return null;
}

function getFontCssStack(fontFamily: TextElement['fontFamily']): string {
  if (fontFamily === 'serif') return 'Georgia, "Noto Serif KR", serif';
  if (fontFamily === 'mono') return '"JetBrains Mono", "Fira Code", monospace';
  return '"Pretendard Variable", -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif';
}

function wrapCanvasTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of para) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    lines.push(current);
  }
  return lines;
}

async function renderTextElementToPngBytes(
  el: TextElement,
  pageWidthPt: number,
  pageHeightPt: number,
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;
  const scale = 3;
  const pxW = Math.max(24, Math.round(el.w * pageWidthPt * scale));
  const pxH = Math.max(24, Math.round(el.h * pageHeightPt * scale));
  const canvas = document.createElement('canvas');
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const fontPx = (el.fontSize / 1000) * pageWidthPt * scale;
  const weight = el.bold ? '700' : '500';
  const style = el.italic ? 'italic' : 'normal';
  const font = `${style} ${weight} ${fontPx}px ${getFontCssStack(el.fontFamily)}`;
  // A canvas does not wait for a web font: without this, text not shown on screen yet
  // would be exported in the device's own font
  const text = el.mode === 'checklist' ? el.checklist.map((i) => i.text).join('') : el.text;
  await document.fonts?.load(font, text || ' ').catch(() => []);

  if (el.backgroundColor && el.backgroundColor !== 'transparent') {
    ctx.fillStyle = el.backgroundColor;
    ctx.fillRect(0, 0, pxW, pxH);
  }

  ctx.font = font;
  ctx.fillStyle = el.color;
  ctx.textBaseline = 'top';

  // The same gaps as on the screen (.page-el-text): 1000 units are the page width
  const unit = (pageWidthPt * scale) / 1000;
  const padX = Math.min(10 * unit, fontPx * 0.6);
  const padY = Math.min(8 * unit, fontPx * 0.5);
  const signGap = Math.min(8 * unit, fontPx * 0.45);
  const lineH = fontPx * 1.42;
  let y = padY;

  if (el.mode === 'checklist') {
    for (const item of el.checklist) {
      if (y + lineH > pxH) break;
      const boxSize = Math.round(fontPx * 0.85);
      ctx.strokeStyle = item.checked ? '#0f766e' : el.color;
      ctx.lineWidth = fontPx * 0.09;
      ctx.strokeRect(padX, y + fontPx * 0.12, boxSize, boxSize);
      if (item.checked) {
        ctx.beginPath();
        ctx.moveTo(padX + boxSize * 0.2, y + fontPx * 0.55);
        ctx.lineTo(padX + boxSize * 0.45, y + fontPx * 0.8);
        ctx.lineTo(padX + boxSize * 0.82, y + fontPx * 0.28);
        ctx.stroke();
      }
      const lines = wrapCanvasTextLines(ctx, item.text, Math.max(20, pxW - padX * 2 - boxSize - signGap));
      for (const line of lines) {
        if (y + lineH > pxH) break;
        ctx.fillText(line, padX + boxSize + signGap, y);
        y += lineH;
      }
    }
  } else {
    ctx.textAlign = el.align;
    const anchorX =
      el.align === 'center' ? pxW / 2 : el.align === 'right' ? pxW - padX : padX;
    const lines = wrapCanvasTextLines(ctx, el.text, Math.max(20, pxW - padX * 2));
    for (const line of lines) {
      if (y + lineH > pxH) break;
      ctx.fillText(line, anchorX, y);
      y += lineH;
    }
  }

  const dataUrl = canvas.toDataURL('image/png');
  return dataUrlToBytes(dataUrl)?.bytes ?? null;
}

/**
 * Where a page's "displayed" coordinate system (what the editor shows: top-left origin, y down,
 * size widthPt × heightPt after all rotations) lives inside the PDF page's unrotated user space.
 */
export interface PdfPageFrame {
  /** Displayed (post-rotation) page size in points — the space normalized coords refer to */
  widthPt: number;
  heightPt: number;
  /** Crop/media box of the PDF page in unrotated user space */
  box: { x: number; y: number; width: number; height: number };
  /** Total /Rotate of the page (intrinsic + user), clockwise degrees */
  rotation: number;
}

function normalizeRightAngle(deg: number): 0 | 90 | 180 | 270 {
  const n = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  return n as 0 | 90 | 180 | 270;
}

/**
 * Map a displayed point (u → right, v → down, in points) to unrotated PDF user space.
 * Must stay identical to the stroke transform built by getSvgOriginAndRotation
 * (translate → rotate → flip y), so elements line up with handwriting.
 */
export function mapDisplayedPointToPdf(
  frame: PdfPageFrame,
  u: number,
  v: number,
): { x: number; y: number } {
  const { box } = frame;
  switch (normalizeRightAngle(frame.rotation)) {
    case 90:
      return { x: box.x + v, y: box.y + u };
    case 180:
      return { x: box.x + box.width - u, y: box.y + v };
    case 270:
      return { x: box.x + box.width - v, y: box.y + box.height - u };
    case 0:
    default:
      return { x: box.x + u, y: box.y + box.height - v };
  }
}

/**
 * pdf-lib draws images/rectangles from their bottom-left corner and rotates around that corner
 * (counter-clockwise). The editor rotates elements clockwise around their center. Convert a
 * displayed box (center + size + CSS rotation) into pdf-lib draw options.
 */
export function placeRotatedBoxInPdf(
  frame: PdfPageFrame,
  centerU: number,
  centerV: number,
  widthPt: number,
  heightPt: number,
  cssRotationDeg: number,
): { x: number; y: number; width: number; height: number; rotateDeg: number } {
  const c = mapDisplayedPointToPdf(frame, centerU, centerV);
  const rotateDeg = normalizeRightAngle(frame.rotation) - (cssRotationDeg || 0);
  const rad = (rotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hx = -widthPt / 2;
  const hy = -heightPt / 2;
  return {
    x: c.x + hx * cos - hy * sin,
    y: c.y + hx * sin + hy * cos,
    width: widthPt,
    height: heightPt,
    rotateDeg,
  };
}

function fitContain(
  boxW: number,
  boxH: number,
  imgW: number,
  imgH: number,
): { w: number; h: number } {
  if (imgW <= 0 || imgH <= 0 || boxW <= 0 || boxH <= 0) return { w: boxW, h: boxH };
  const scale = Math.min(boxW / imgW, boxH / imgH);
  return { w: imgW * scale, h: imgH * scale };
}

function rotateAround(
  x: number,
  y: number,
  cx: number,
  cy: number,
  deg: number,
): { x: number; y: number } {
  if (!deg) return { x, y };
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - cx;
  const dy = y - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/**
 * Compute an element's PDF annotation /Rect [llx, lly, urx, ury] in unrotated PDF user space,
 * accounting for page /Rotate, CropBox offset, and CSS element rotation around center.
 */
export function computeElementPdfRect(
  frame: PdfPageFrame,
  el: Pick<PageElement, 'x' | 'y' | 'w' | 'h' | 'rotation'>,
): [number, number, number, number] {
  const W = frame.widthPt;
  const H = frame.heightPt;
  const u0 = el.x * W;
  const v0 = el.y * H;
  const u1 = (el.x + el.w) * W;
  const v1 = (el.y + el.h) * H;
  const cu = (u0 + u1) / 2;
  const cv = (v0 + v1) / 2;
  const deg = el.rotation ?? 0;

  const corners = [
    rotateAround(u0, v0, cu, cv, deg),
    rotateAround(u1, v0, cu, cv, deg),
    rotateAround(u1, v1, cu, cv, deg),
    rotateAround(u0, v1, cu, cv, deg),
  ].map((pt) => mapDisplayedPointToPdf(frame, pt.x, pt.y));

  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const { box } = frame;
  const minX = Math.max(box.x, Math.min(box.x + box.width, Math.min(...xs)));
  const maxX = Math.max(box.x, Math.min(box.x + box.width, Math.max(...xs)));
  const minY = Math.max(box.y, Math.min(box.y + box.height, Math.min(...ys)));
  const maxY = Math.max(box.y, Math.min(box.y + box.height, Math.max(...ys)));
  return [minX, minY, maxX, maxY];
}

function addInternalPageLinkAnnotation(
  doc: PDFDocument,
  sourcePage: PDFPage,
  targetPage: PDFPage,
  rect: [number, number, number, number],
): void {
  if (rect[2] - rect[0] <= 0.5 || rect[3] - rect[1] <= 0.5) return;
  const linkAnnot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: rect,
    Border: [0, 0, 0],
    Dest: [targetPage.ref, PDFName.of('XYZ'), null, null, null],
  });
  const linkRef = doc.context.register(linkAnnot);
  const existingAnnots = sourcePage.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (existingAnnots) {
    existingAnnots.push(linkRef);
  } else {
    sourcePage.node.set(PDFName.of('Annots'), doc.context.obj([linkRef]));
  }
}

function drawVectorStickerStrokesToPdfPage(
  page: PDFPage,
  sticker: StickerElement,
  frame: PdfPageFrame,
  elementOpacity = 1,
): void {
  if (!sticker.strokes) return;
  const W = frame.widthPt;
  const H = frame.heightPt;
  const sx = sticker.x * W;
  const sy = sticker.y * H;
  const sw = sticker.w * W;
  const sh = sticker.h * H;
  const cx = sx + sw / 2;
  const cy = sy + sh / 2;
  const origin = getSvgOriginAndRotation(frame.box, frame.rotation);

  for (const st of sticker.strokes) {
    const mappedStroke: Stroke = {
      ...st,
      // Sticker strokes are sized against a 1000-unit sticker box (see VectorStickerSvg);
      // page strokes are sized against a 1000-unit page width.
      size: Math.max(0.2, st.size * sticker.w),
      points: st.points.map((pt) => {
        const r = rotateAround(sx + pt.x * sw, sy + pt.y * sh, cx, cy, sticker.rotation ?? 0);
        return { ...pt, x: r.x / W, y: r.y / H };
      }),
    };
    const svgPath = getStrokeSvgPath(mappedStroke, W, H);
    if (!svgPath) continue;
    page.drawSvgPath(svgPath, {
      x: origin.x,
      y: origin.y,
      rotate: origin.rotate,
      color: hexToPdfRgb(st.color),
      opacity: st.opacity * elementOpacity,
    });
  }
}

async function renderTrackerElementToPngBytes(
  el: TrackerElement,
  nb: TrackerNotebook,
  pageId: string,
  pageWidthPt: number,
  pageHeightPt: number,
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;
  const scale = 3;
  const pxW = Math.max(24, Math.round(el.w * pageWidthPt * scale));
  const pxH = Math.max(24, Math.round(el.h * pageHeightPt * scale));
  const canvas = document.createElement('canvas');
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  drawTrackerBlock(ctx, el, nb, pageId, pxW, pxH);
  return dataUrlToBytes(canvas.toDataURL('image/png'))?.bytes ?? null;
}

async function renderElementsToPdfPage(
  outDoc: PDFDocument,
  page: PDFPage,
  elements: PageElement[],
  frame: PdfPageFrame,
  tracker?: { nb: TrackerNotebook; pageId: string },
): Promise<void> {
  const W = frame.widthPt;
  const H = frame.heightPt;

  for (const el of elements) {
    const elOpacity = getElementOpacity(el);
    const boxW = el.w * W;
    const boxH = el.h * H;
    const centerU = (el.x + el.w / 2) * W;
    const centerV = (el.y + el.h / 2) * H;
    const place = (w: number, h: number) => {
      const p = placeRotatedBoxInPdf(frame, centerU, centerV, w, h, el.rotation ?? 0);
      return {
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        rotate: p.rotateDeg ? degrees(p.rotateDeg) : undefined,
      };
    };

    if (el.kind === 'tracker') {
      const pngBytes = tracker
        ? await renderTrackerElementToPngBytes(el, tracker.nb, tracker.pageId, W, H)
        : null;
      if (pngBytes) {
        const img = await outDoc.embedPng(pngBytes);
        page.drawImage(img, { ...place(boxW, boxH), opacity: elOpacity });
      }
      continue;
    }

    if (el.kind === 'tape') {
      const tape = el as MaskingTapeElement;
      page.drawRectangle({
        ...place(boxW, boxH),
        color: hexToPdfRgb(tape.color),
        opacity: (tape.revealed ? 0.22 : 1) * elOpacity,
      });
      continue;
    }

    if (el.kind === 'image' || (el.kind === 'sticker' && el.stickerKind === 'image')) {
      const dataUrl = el.dataUrl;
      const img = dataUrl ? await embedDataUrlImage(outDoc, dataUrl) : null;
      if (img) {
        const fitted = fitContain(boxW, boxH, img.width, img.height);
        page.drawImage(img, { ...place(fitted.w, fitted.h), opacity: elOpacity });
      }
      continue;
    }

    if (el.kind === 'sticker') {
      if (el.stickerKind === 'strokes') {
        drawVectorStickerStrokesToPdfPage(page, el, frame, elOpacity);
      }
      continue;
    }

    if (el.kind === 'text') {
      const pngBytes = await renderTextElementToPngBytes(el, W, H);
      if (pngBytes) {
        const img = await outDoc.embedPng(pngBytes);
        page.drawImage(img, { ...place(boxW, boxH), opacity: elOpacity });
      } else if (el.backgroundColor !== 'transparent') {
        page.drawRectangle({
          ...place(boxW, boxH),
          color: hexToPdfRgb(el.backgroundColor),
          opacity: 0.9 * elOpacity,
        });
      }
    }
  }
}

export async function exportNotebookToPdf(
  notebook: NotebookMeta,
  sourcePdfBytes: Uint8Array | ArrayBuffer | null,
  pagesById: Map<string, PageData>,
  /** Only these pages; all when left out */
  pageIds?: string[],
  /** PDF pieces that pages refer to, by asset id */
  pieces: Map<string, ArrayBuffer> = new Map(),
): Promise<Uint8Array> {
  const chosen = pageIds ? new Set(pageIds) : null;
  const pageRefs = chosen ? notebook.pages.filter((p) => chosen.has(p.pageId)) : notebook.pages;
  const outDoc = await PDFDocument.create();
  outDoc.setTitle(notebook.title);
  outDoc.setCreator('Syncote');

  // PDF backgrounds: from the source PDF ('') and from each PDF piece
  const backgrounds = new Map<string, PDFPage>();
  const sources: { copies: PDFPage[]; exported: Map<number, PDFPage> }[] = [];
  const sourceKeys = new Set(pageRefs.filter((p) => p.sourceType === 'pdf').map((p) => p.pdfAssetId ?? ''));
  for (const key of sourceKeys) {
    const sourceBytes = key ? pieces.get(key) : sourcePdfBytes;
    if (!sourceBytes) continue;
    const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
    const refs = pageRefs.filter(
      (p) =>
        p.sourceType === 'pdf' &&
        (p.pdfAssetId ?? '') === key &&
        p.pdfPageNumber &&
        p.pdfPageNumber <= srcDoc.getPageCount(),
    );
    const indexes = refs.map((p) => p.pdfPageNumber! - 1);
    const copies = await copySourcePages(outDoc, srcDoc, indexes);
    const exported = new Map<number, PDFPage>();
    refs.forEach((ref, i) => {
      backgrounds.set(ref.pageId, copies[i]);
      if (!exported.has(indexes[i])) exported.set(indexes[i], copies[i]);
    });
    sources.push({ copies, exported });
  }

  const pdfPageById = new Map<string, PDFPage>();
  const exportedPages: Array<{
    pdfPage: PDFPage;
    frame: PdfPageFrame;
    elements: PageElement[];
  }> = [];

  for (const pageRef of pageRefs) {
    const pageData = pagesById.get(pageRef.pageId);
    const trackerCtx = { nb: notebook, pageId: pageRef.pageId };
    const strokes = pageData?.strokes ?? [];
    // Same paint order as the editor: below-ink elements → handwriting → above-ink elements
    const { below: belowElements, above: aboveElements } = splitElementsByLayer(
      pageData?.elements ?? [],
    );

    const copied = backgrounds.get(pageRef.pageId);
    if (copied) {
      const intrinsicAngle = copied.getRotation().angle;
      const totalRot = (intrinsicAngle + pageRef.rotation) % 360;
      if (pageRef.rotation !== 0) {
        copied.setRotation(degrees(totalRot));
      }
      outDoc.addPage(copied);

      const box = copied.getCropBox() ?? copied.getMediaBox();
      const { widthPt, heightPt } = getEffectivePageDimensionsPt(pageRef);

      const frame: PdfPageFrame = {
        widthPt,
        heightPt,
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
        rotation: totalRot,
      };
      if (belowElements.length > 0) {
        await renderElementsToPdfPage(outDoc, copied, belowElements, frame, trackerCtx);
      }

      if (strokes.length > 0) {
        const origin = getSvgOriginAndRotation(box, totalRot);
        for (const stroke of strokes) {
          const svgPath = getStrokeSvgPath(stroke, widthPt, heightPt);
          if (!svgPath) continue;
          copied.drawSvgPath(svgPath, {
            x: origin.x,
            y: origin.y,
            rotate: origin.rotate,
            color: hexToPdfRgb(stroke.color),
            opacity: stroke.opacity,
            blendMode:
              stroke.tool === 'highlighter' ? BlendMode.Multiply : BlendMode.Normal,
          });
        }
      }
      if (aboveElements.length > 0) {
        await renderElementsToPdfPage(outDoc, copied, aboveElements, frame, trackerCtx);
      }
      pdfPageById.set(pageRef.pageId, copied);
      exportedPages.push({ pdfPage: copied, frame, elements: pageData?.elements ?? [] });
      continue;
    }

    // Template page (or fallback blank page)
    const { widthPt, heightPt } = getEffectivePageDimensionsPt(pageRef);
    const added = outDoc.addPage([widthPt, heightPt]);
    drawPaperTemplateToPdfPage(
      added,
      pageRef.template ?? 'blank',
      widthPt,
      heightPt,
      pageRef.paperColor,
    );

    const templateFrame: PdfPageFrame = {
      widthPt,
      heightPt,
      box: { x: 0, y: 0, width: widthPt, height: heightPt },
      rotation: 0,
    };
    if (belowElements.length > 0) {
      await renderElementsToPdfPage(outDoc, added, belowElements, templateFrame, trackerCtx);
    }

    for (const stroke of strokes) {
      const svgPath = getStrokeSvgPath(stroke, widthPt, heightPt);
      if (!svgPath) continue;
      added.drawSvgPath(svgPath, {
        x: 0,
        y: heightPt,
        color: hexToPdfRgb(stroke.color),
        opacity: stroke.opacity,
        blendMode: stroke.tool === 'highlighter' ? BlendMode.Multiply : BlendMode.Normal,
      });
    }

    if (aboveElements.length > 0) {
      await renderElementsToPdfPage(outDoc, added, aboveElements, templateFrame, trackerCtx);
    }
    pdfPageById.set(pageRef.pageId, added);
    exportedPages.push({ pdfPage: added, frame: templateFrame, elements: pageData?.elements ?? [] });
  }

  for (const { exported, copies } of sources) reconnectLinks(outDoc, exported, copies);
  for (const entry of exportedPages) {
    for (const el of entry.elements) {
      if (!el.linkPageId) continue;
      const targetPdfPage = pdfPageById.get(el.linkPageId);
      if (!targetPdfPage || targetPdfPage === entry.pdfPage) continue;
      const rect = computeElementPdfRect(entry.frame, el);
      addInternalPageLinkAnnotation(outDoc, entry.pdfPage, targetPdfPage, rect);
    }
  }

  return outDoc.save();
}

export { getPageSummaryLabel } from '../utils/pageOps.ts';
