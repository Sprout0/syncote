import { getNotebookPdfBlob, hydratePageFromStorage, db } from '../db/storage.ts';
import type { NotebookMeta, PageData } from '../types/schema.ts';
import { createId } from '../utils/pageOps.ts';
import { renderPageThumbnail } from './pageThumbnail.ts';
import { loadPdfDocument, releasePdfDocument } from './pdfLoader.ts';
import { getPdfPieceBlob } from './pdfPieces.ts';
import { templateElementsForPage } from './sampleDiaryLayout.ts';

const COVER_WIDTH = 320;

/**
 * Library cover (its first page) of a notebook that is not open; the editor draws the cover of
 * an open one. null: nothing to draw, or the page's PDF is not on this device yet.
 */
export async function drawStoredCover(nb: NotebookMeta): Promise<string | null> {
  const page = nb.pages[0];
  if (!page) return null;
  const row = await db.pages.get(page.pageId);
  const elements = nb.diaryTemplate ? templateElementsForPage(nb.diaryTemplate, page) : [];
  const data = row ? await hydratePageFromStorage(row) : ({ strokes: [], elements } as unknown as PageData);
  if (page.sourceType !== 'pdf') return renderPageThumbnail(page, data, null, COVER_WIDTH, nb);

  const blob = page.pdfAssetId ? await getPdfPieceBlob(page.pdfAssetId) : await getNotebookPdfBlob(nb.id);
  if (!blob) return null;
  // Its own copy: the notebook may be opened or closed, or its cover drawn again, meanwhile
  const key = `cover:${createId('doc')}`;
  try {
    return await renderPageThumbnail(page, data, await loadPdfDocument(key, blob), COVER_WIDTH, nb);
  } finally {
    await releasePdfDocument(key);
  }
}
