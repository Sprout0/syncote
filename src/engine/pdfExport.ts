import { BlendMode, PDFDocument, degrees, rgb } from 'pdf-lib';
import type { NotebookMeta, PageData, PageRef } from '../types/schema.ts';
import { getEffectivePageDimensionsPt } from '../utils/pageOps.ts';
import { getStrokeSvgPath } from './inkRenderer.ts';
import { drawPaperTemplateToPdfPage } from './paperTemplates.ts';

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

        if (strokes.length > 0) {
          const box = copied.getCropBox() ?? copied.getMediaBox();
          const { widthPt, heightPt } = getEffectivePageDimensionsPt(pageRef);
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
