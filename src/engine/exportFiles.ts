import type { NotebookMeta, PageData } from '../types/schema.ts';
import { exportFileName, MissingPdfPagesError } from '../utils/pageRange.ts';
import { collectNotebookAssetIds } from '../db/pageAssets.ts';
import { exportNotebookToPdf } from './pdfExport.ts';
import { getPdfPieceBlob } from './pdfPieces.ts';
import { loadPdfDocument, releasePdfDocument, renderPdfPageToCanvas } from './pdfLoader.ts';

export type ExportFormat = 'pdf' | 'image';

/** Images come at 200 dpi, limited so that tablets can still allocate the canvas */
const IMAGE_SCALE = 200 / 72;
const MAX_IMAGE_SIDE = 4096;

/** The chosen pages (1-based) as one PDF, or as one PNG per page */
export async function buildExportFiles(
  notebook: NotebookMeta,
  sourcePdf: Blob | null,
  pagesById: Map<string, PageData>,
  pageNumbers: number[],
  format: ExportFormat,
  onProgress?: (done: number, total: number) => void,
): Promise<File[]> {
  const total = notebook.pages.length;
  const refs = pageNumbers.map((n) => notebook.pages[n - 1]);
  const pieces = new Map<string, ArrayBuffer>();
  for (const id of collectNotebookAssetIds({ pages: refs })) {
    const piece = await getPdfPieceBlob(id);
    if (piece) pieces.set(id, await piece.arrayBuffer());
  }
  // Never hand out pages that silently lost their background
  const missing = pageNumbers.filter((_, i) => {
    const page = refs[i];
    return page.sourceType === 'pdf' && !(page.pdfAssetId ? pieces.has(page.pdfAssetId) : sourcePdf);
  });
  if (missing.length > 0) throw new MissingPdfPagesError(missing);
  const bytes = await exportNotebookToPdf(
    notebook,
    sourcePdf ? await sourcePdf.arrayBuffer() : null,
    pagesById,
    refs.map((p) => p.pageId),
    pieces,
  );
  const pdf = new File([bytes as Uint8Array<ArrayBuffer>], exportFileName(notebook.title, pageNumbers, total, 'pdf'), {
    type: 'application/pdf',
  });
  if (format === 'pdf') return [pdf];

  // Drawn from the exported PDF, so an image shows exactly what the PDF shows
  const key = `export:${notebook.id}`;
  const doc = await loadPdfDocument(key, pdf);
  const canvas = document.createElement('canvas');
  try {
    const files: File[] = [];
    for (const [i, number] of pageNumbers.entries()) {
      onProgress?.(i, pageNumbers.length);
      const { width, height } = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
      const scale = Math.min(IMAGE_SCALE, MAX_IMAGE_SIDE / Math.max(width, height));
      await renderPdfPageToCanvas(doc, i + 1, canvas, Math.round(width * scale), 0, 1);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('image export failed');
      files.push(new File([blob], exportFileName(notebook.title, [number], total, 'png'), { type: 'image/png' }));
    }
    return files;
  } finally {
    canvas.width = 0;
    await releasePdfDocument(key);
  }
}
