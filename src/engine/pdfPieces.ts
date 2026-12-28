import type { AssetRecord } from '../db/pageAssets.ts';
import { blobToDataUrl, computeAssetId, dataUrlToBlob } from '../db/pageAssets.ts';
import { getAssetRecord, localAssetStore } from '../db/storage.ts';

/**
 * PDF pieces: a notebook has one source PDF, so PDF pages that come from another notebook bring
 * their background along as a small PDF of their own. It is kept in the asset store like the
 * images (content-addressed, synced once, backed up); `PageRef.pdfAssetId` refers to it.
 */

/** The given pages (1-based), in that order, as one PDF. Links among them keep working. */
export async function extractPdfPages(source: ArrayBuffer, pageNumbers: number[]): Promise<Blob> {
  const [{ PDFDocument }, { copySourcePages, reconnectLinks }] = await Promise.all([
    import('pdf-lib'),
    import('./pdfSourcePages.ts'),
  ]);
  const src = await PDFDocument.load(source, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const indexes = pageNumbers.map((n) => n - 1);
  const pages = await copySourcePages(out, src, indexes);
  for (const page of pages) out.addPage(page);
  reconnectLinks(out, new Map(indexes.map((index, i) => [index, pages[i]])), pages);
  return new Blob([(await out.save()) as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}

export async function pdfPieceRecord(piece: Blob): Promise<AssetRecord> {
  const dataUrl = await blobToDataUrl(piece);
  return { id: await computeAssetId(dataUrl), dataUrl, createdAt: Date.now() };
}

/** Stores a piece; returns its asset id */
export async function savePdfPiece(piece: Blob): Promise<string> {
  const record = await pdfPieceRecord(piece);
  await localAssetStore.putIfMissing(record);
  return record.id;
}

/** null: not on this device (yet) */
export async function getPdfPieceBlob(assetId: string): Promise<Blob | null> {
  const record = await getAssetRecord(assetId);
  return record ? dataUrlToBlob(record.dataUrl) : null;
}
