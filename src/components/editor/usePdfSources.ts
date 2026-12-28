import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { collectNotebookAssetIds } from '../../db/pageAssets.ts';
import { getNotebookPdfBlob } from '../../db/storage.ts';
import { loadPdfDocument, pdfPieceKey } from '../../engine/pdfLoader.ts';
import { getPdfPieceBlob } from '../../engine/pdfPieces.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { NotebookMeta, PageRef } from '../../types/schema.ts';

const MAIN = 'main';

/**
 * The PDF document behind each page: the notebook's source PDF or a PDF piece (pdfPieces.ts).
 * For one notebook: mount the component again (key) for another.
 */
export function usePdfSources(notebook: NotebookMeta): {
  mainDoc: PDFDocumentProxy | null;
  /** null: paper page, or its PDF is not loaded (yet) */
  docFor: (page: PageRef) => PDFDocumentProxy | null;
} {
  const showToast = useAppStore((s) => s.showToast);
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const [docs, setDocs] = useState<ReadonlyMap<string, PDFDocumentProxy>>(new Map());

  const loadedRef = useRef(new Set<string>());
  const { id: notebookId, hasSourcePdf } = notebook;
  const pieceIds = collectNotebookAssetIds(notebook).join(' ');
  useEffect(() => {
    let active = true;
    const load = async (key: string, cacheKey: string, read: () => Promise<Blob | null | undefined>) => {
      if (loadedRef.current.has(key)) return;
      try {
        const blob = await read();
        if (!blob || !active) return;
        const doc = await loadPdfDocument(cacheKey, blob);
        if (!active) return;
        loadedRef.current.add(key);
        setDocs((prev) => (prev.get(key) === doc ? prev : new Map(prev).set(key, doc)));
      } catch {
        if (active) showToast('PDF 문서를 로드하지 못했습니다.');
      }
    };
    if (hasSourcePdf) void load(MAIN, notebookId, () => getNotebookPdfBlob(notebookId));
    for (const id of pieceIds ? pieceIds.split(' ') : []) {
      void load(id, pdfPieceKey(id), () => getPdfPieceBlob(id));
    }
    return () => {
      active = false;
    };
    // After a sync: a PDF that was still missing may have arrived
  }, [notebookId, hasSourcePdf, pieceIds, lastSyncedAt, showToast]);

  const docFor = useCallback(
    (page: PageRef) => (page.sourceType === 'pdf' ? (docs.get(page.pdfAssetId ?? MAIN) ?? null) : null),
    [docs],
  );
  return { mainDoc: docs.get(MAIN) ?? null, docFor };
}
