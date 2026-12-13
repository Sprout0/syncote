import { BlendMode, PDFDocument, degrees, rgb, type PDFImage, type PDFPage } from 'pdf-lib';
import type {
  MaskingTapeElement,
  NotebookMeta,
  PageData,
  PageElement,
  PageRef,
  StickerElement,
  Stroke,
  TextElement,
} from '../types/schema.ts';
import { getEffectivePageDimensionsPt } from '../utils/pageOps.ts';
import { canvasHasTransparency } from './imageOptimize.ts';
import { getStrokeSvgPath } from './inkRenderer.ts';
import { drawPaperTemplateToPdfPage } from './paperTemplates.ts';
import { getElementOpacity, splitElementsByLayer } from './elementOrder.ts';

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

function getSvgOriginAndRotation(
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
  return '"Pretendard", -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif';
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

  if (el.backgroundColor && el.backgroundColor !== 'transparent') {
    ctx.fillStyle = el.backgroundColor;
    ctx.fillRect(0, 0, pxW, pxH);
  }

  const fontPx = Math.max(10, (el.fontSize / 1000) * pageWidthPt * scale);
  const weight = el.bold ? '700' : '500';
  const style = el.italic ? 'italic' : 'normal';
  ctx.font = `${style} ${weight} ${fontPx}px ${getFontCssStack(el.fontFamily)}`;
  ctx.fillStyle = el.color;
  ctx.textBaseline = 'top';

  const pad = 8 * scale;
  const lineH = fontPx * 1.42;
  let y = pad;

  if (el.mode === 'checklist') {
    for (const item of el.checklist) {
      if (y + lineH > pxH) break;
      const boxSize = Math.round(fontPx * 0.85);
      ctx.strokeStyle = item.checked ? '#0f766e' : el.color;
      ctx.lineWidth = Math.max(1.5, 1.4 * scale);
      ctx.strokeRect(pad, y + fontPx * 0.12, boxSize, boxSize);
      if (item.checked) {
        ctx.beginPath();
        ctx.moveTo(pad + boxSize * 0.2, y + fontPx * 0.55);
        ctx.lineTo(pad + boxSize * 0.45, y + fontPx * 0.8);
        ctx.lineTo(pad + boxSize * 0.82, y + fontPx * 0.28);
        ctx.stroke();
      }
      const lines = wrapCanvasTextLines(ctx, item.text, Math.max(20, pxW - pad * 2 - boxSize - 8 * scale));
      for (const line of lines) {
        if (y + lineH > pxH) break;
        ctx.fillText(line, pad + boxSize + 6 * scale, y);
        y += lineH;
      }
    }
  } else {
    ctx.textAlign = el.align;
    const anchorX =
      el.align === 'center' ? pxW / 2 : el.align === 'right' ? pxW - pad : pad;
    const lines = wrapCanvasTextLines(ctx, el.text, Math.max(20, pxW - pad * 2));
    for (const line of lines) {
      if (y + lineH > pxH) break;
      ctx.fillText(line, anchorX, y);
      y += lineH;
    }
  }

  const dataUrl = canvas.toDataURL('image/png');
  return dataUrlToBytes(dataUrl)?.bytes ?? null;
}

function drawNormalizedBoxInPdfSpace(
  page: PDFPage,
  pageWidthPt: number,
  pageHeightPt: number,
  xNorm: number,
  yNorm: number,
  wNorm: number,
  hNorm: number,
) {
  const x = xNorm * pageWidthPt;
  const w = wNorm * pageWidthPt;
  const h = hNorm * pageHeightPt;
  const y = pageHeightPt - (yNorm + hNorm) * pageHeightPt;
  return { x, y, w, h, page };
}

function fitImageRectContain(
  rect: { x: number; y: number; w: number; h: number },
  imgW: number,
  imgH: number,
): { x: number; y: number; w: number; h: number } {
  if (imgW <= 0 || imgH <= 0 || rect.w <= 0 || rect.h <= 0) {
    return rect;
  }
  const scale = Math.min(rect.w / imgW, rect.h / imgH);
  const drawnW = imgW * scale;
  const drawnH = imgH * scale;
  return {
    x: rect.x + (rect.w - drawnW) / 2,
    y: rect.y + (rect.h - drawnH) / 2,
    w: drawnW,
    h: drawnH,
  };
}

function drawVectorStickerStrokesToPdfPage(
  page: PDFPage,
  sticker: StickerElement,
  pageWidthPt: number,
  pageHeightPt: number,
  elementOpacity = 1,
): void {
  if (!sticker.strokes) return;
  const sx = sticker.x * pageWidthPt;
  const syTop = sticker.y * pageHeightPt;
  const sw = sticker.w * pageWidthPt;
  const sh = sticker.h * pageHeightPt;

  for (const st of sticker.strokes) {
    const mappedStroke: Stroke = {
      ...st,
      size: Math.max(1, st.size * sticker.w * (pageWidthPt / 1000) * (1000 / Math.max(1, sw))),
      points: st.points.map((pt) => ({
        ...pt,
        x: (sx + pt.x * sw) / pageWidthPt,
        y: (syTop + pt.y * sh) / pageHeightPt,
      })),
    };
    const svgPath = getStrokeSvgPath(mappedStroke, pageWidthPt, pageHeightPt);
    if (!svgPath) continue;
    page.drawSvgPath(svgPath, {
      x: 0,
      y: pageHeightPt,
      color: hexToPdfRgb(st.color),
      opacity: st.opacity * elementOpacity,
    });
  }
}

async function renderElementsToPdfPage(
  outDoc: PDFDocument,
  page: PDFPage,
  elements: PageElement[],
  widthPt: number,
  heightPt: number,
): Promise<void> {
  for (const el of elements) {
    const rect = drawNormalizedBoxInPdfSpace(page, widthPt, heightPt, el.x, el.y, el.w, el.h);
    const elOpacity = getElementOpacity(el);

    if (el.kind === 'tape') {
      const tape = el as MaskingTapeElement;
      page.drawRectangle({
        x: rect.x,
        y: rect.y,
        width: rect.w,
        height: rect.h,
        color: hexToPdfRgb(tape.color),
        opacity: (tape.revealed ? 0.22 : 1) * elOpacity,
        rotate: tape.rotation ? degrees(-tape.rotation) : undefined,
      });
      continue;
    }

    if (el.kind === 'image') {
      const img = await embedDataUrlImage(outDoc, el.dataUrl);
      if (img) {
        const fitted = fitImageRectContain(rect, img.width, img.height);
        page.drawImage(img, {
          x: fitted.x,
          y: fitted.y,
          width: fitted.w,
          height: fitted.h,
          rotate: el.rotation ? degrees(-el.rotation) : undefined,
          opacity: elOpacity,
        });
      }
      continue;
    }

    if (el.kind === 'sticker') {
      if (el.stickerKind === 'image' && el.dataUrl) {
        const img = await embedDataUrlImage(outDoc, el.dataUrl);
        if (img) {
          const fitted = fitImageRectContain(rect, img.width, img.height);
          page.drawImage(img, {
            x: fitted.x,
            y: fitted.y,
            width: fitted.w,
            height: fitted.h,
            rotate: el.rotation ? degrees(-el.rotation) : undefined,
            opacity: elOpacity,
          });
        }
      } else if (el.stickerKind === 'strokes') {
        drawVectorStickerStrokesToPdfPage(page, el, widthPt, heightPt, elOpacity);
      }
      continue;
    }

    if (el.kind === 'text') {
      const pngBytes = await renderTextElementToPngBytes(el, widthPt, heightPt);
      if (pngBytes) {
        const img = await outDoc.embedPng(pngBytes);
        page.drawImage(img, {
          x: rect.x,
          y: rect.y,
          width: rect.w,
          height: rect.h,
          rotate: el.rotation ? degrees(-el.rotation) : undefined,
          opacity: elOpacity,
        });
      } else if (el.backgroundColor !== 'transparent') {
        page.drawRectangle({
          x: rect.x,
          y: rect.y,
          width: rect.w,
          height: rect.h,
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
): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();
  outDoc.setTitle(notebook.title);
  outDoc.setCreator('Syncote');

  let srcDoc: PDFDocument | null = null;
  if (sourcePdfBytes) {
    srcDoc = await PDFDocument.load(sourcePdfBytes, { ignoreEncryption: true });
  }

  for (const pageRef of notebook.pages) {
    const pageData = pagesById.get(pageRef.pageId);
    const strokes = pageData?.strokes ?? [];
    // Same paint order as the editor: below-ink elements → handwriting → above-ink elements
    const { below: belowElements, above: aboveElements } = splitElementsByLayer(
      pageData?.elements ?? [],
    );

    if (pageRef.sourceType === 'pdf' && srcDoc && pageRef.pdfPageNumber) {
      const srcIdx = pageRef.pdfPageNumber - 1;
      if (srcIdx >= 0 && srcIdx < srcDoc.getPageCount()) {
        const [copied] = await outDoc.copyPages(srcDoc, [srcIdx]);
        const intrinsicAngle = copied.getRotation().angle;
        const totalRot = (intrinsicAngle + pageRef.rotation) % 360;
        if (pageRef.rotation !== 0) {
          copied.setRotation(degrees(totalRot));
        }
        outDoc.addPage(copied);

        const box = copied.getCropBox() ?? copied.getMediaBox();
        const { widthPt, heightPt } = getEffectivePageDimensionsPt(pageRef);

        // For rotated PDF pages, embed elements safely in media box width/height
        const elW = totalRot === 0 ? widthPt : box.width;
        const elH = totalRot === 0 ? heightPt : box.height;
        if (belowElements.length > 0) {
          await renderElementsToPdfPage(outDoc, copied, belowElements, elW, elH);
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
          await renderElementsToPdfPage(outDoc, copied, aboveElements, elW, elH);
        }
        continue;
      }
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

    if (belowElements.length > 0) {
      await renderElementsToPdfPage(outDoc, added, belowElements, widthPt, heightPt);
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
      await renderElementsToPdfPage(outDoc, added, aboveElements, widthPt, heightPt);
    }
  }

  return outDoc.save();
}

export async function downloadNotebookPdf(
  notebook: NotebookMeta,
  sourcePdfBlob: Blob | null,
  pagesMap: Map<string, PageData>,
): Promise<void> {
  const bytes = sourcePdfBlob ? await sourcePdfBlob.arrayBuffer() : null;
  const pdfBytes = await exportNotebookToPdf(notebook, bytes, pagesMap);
  const blobCopy = new Uint8Array(pdfBytes.byteLength);
  blobCopy.set(pdfBytes);
  const outBlob = new Blob([blobCopy], { type: 'application/pdf' });
  const url = URL.createObjectURL(outBlob);
  const a = document.createElement('a');
  a.href = url;
  const safeName = (notebook.title || 'syncote-note').replace(/[\\/:*?"<>|]+/g, '_');
  a.download = `${safeName}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function getPageSummaryLabel(page: PageRef, index: number): string {
  if (page.sourceType === 'pdf') {
    return `${index + 1}쪽 (PDF p.${page.pdfPageNumber ?? index + 1})`;
  }
  return `${index + 1}쪽 (${page.template ?? 'blank'})`;
}
