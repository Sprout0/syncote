// @vitest-environment node
// (Node's Blob is a real one that IndexedDB can store and slice; jsdom's is not)
import 'fake-indexeddb/auto';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackup, readBackup, restoreBackup } from '../db/backup.ts';
import { blobToDataUrl, collectNotebookAssetIds, resetAssetCachesForTests } from '../db/pageAssets.ts';
import { db, getAssetRecord, getNotebookMeta, pruneUnusedAssets } from '../db/storage.ts';
import { extractPdfPages, getPdfPieceBlob, savePdfPiece } from '../engine/pdfPieces.ts';
import { inspectStorageBreakdown } from '../engine/storageDiagnostics.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageRef } from '../types/schema.ts';

// In-memory Google Drive
const drive = vi.hoisted(() => {
  const nodes = new Map<string, { id: string; name: string; parent?: string; json?: string; blob?: Blob }>();
  return { nodes, uploads: [] as string[], failDownloads: false };
});

vi.mock('../sync/driveClient.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/driveClient.ts')>();
  const find = (name: string, parent?: string) =>
    [...drive.nodes.values()].find((n) => n.name === name && (!parent || n.parent === parent)) ?? null;
  const put = (p: { fileId?: string; name: string; parentId?: string }, body: { json?: string; blob?: Blob }) => {
    const id = p.fileId ?? find(p.name, p.parentId)?.id ?? `drv_${drive.nodes.size + 1}`;
    drive.nodes.set(id, { id, name: p.name, parent: p.parentId, ...body });
    drive.uploads.push(p.name);
    return id;
  };
  const get = (id: string) => {
    const node = drive.nodes.get(id);
    if (!node) throw new actual.DriveApiError('Not Found', 404);
    return node;
  };
  return {
    ...actual,
    findDriveItem: async (_t: string, p: { name: string; parentId?: string }) => {
      const n = find(p.name, p.parentId);
      return n ? { id: n.id, name: n.name, mimeType: '' } : null;
    },
    verifyDriveItemExists: async (_t: string, id: string) => drive.nodes.has(id),
    ensureDriveFolder: async (_t: string, name: string, parentId?: string) =>
      find(name, parentId)?.id ?? put({ name, parentId }, {}),
    uploadDriveJsonFile: async (_t: string, p: { fileId?: string; name: string; parentId: string; data: unknown }) =>
      put(p, { json: JSON.stringify(p.data) }),
    uploadDriveBinaryFile: async (_t: string, p: { fileId?: string; name: string; parentId: string; blob: Blob }) =>
      put(p, { blob: p.blob }),
    downloadDriveJsonFile: async (_t: string, id: string) => JSON.parse(get(id).json!),
    downloadDriveBlobFile: async (_t: string, id: string) => {
      if (drive.failDownloads) throw new actual.DriveApiError('Unavailable', 503);
      return get(id).blob!;
    },
  };
});

/** One page per width; `links` are [from, to] page numbers (1-based) */
async function makePdf(widths: number[], links: [number, number][] = []): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const pages = widths.map((w) => doc.addPage([w, 400]));
  for (const [from, to] of links) {
    const annot = doc.context.register(
      doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: [pages[to - 1].ref, 'Fit'] }),
    );
    const node = pages[from - 1].node;
    const annots = node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (annots) annots.push(annot);
    else node.set(PDFName.of('Annots'), doc.context.obj([annot]));
  }
  return (await doc.save()).slice().buffer;
}

/** Page numbers (1-based) that the links of each page open */
async function linkTargets(pdf: Blob): Promise<number[][]> {
  const doc = await PDFDocument.load(await pdf.arrayBuffer());
  const refs = doc.getPages().map((p) => p.ref.toString());
  return doc.getPages().map((page) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return [];
    return Array.from({ length: annots.size() }, (_, i) => {
      const dest = annots.lookup(i, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
      return refs.indexOf((dest.get(0) as PDFRef).toString()) + 1;
    });
  });
}

const pieceRef = (pageId: string, pdfAssetId: string, pdfPageNumber: number): PageRef => ({
  pageId,
  sourceType: 'pdf',
  pdfAssetId,
  pdfPageNumber,
  widthPt: 300,
  heightPt: 400,
  rotation: 0,
});
const notebook = (pages: PageRef[]): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id: 'nb1',
  title: '받는 노트',
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: false,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: false,
  pages,
  dateMap: {},
  createdAt: 1000,
  updatedAt: 2000,
});

/** A notebook with two pages that live in a piece */
async function notebookWithPiece(): Promise<string> {
  const id = await savePdfPiece(await extractPdfPages(await makePdf([300, 310, 320]), [1, 3]));
  await db.notebooks.put(notebook([pieceRef('p1', id, 1), pieceRef('p2', id, 2)]));
  return id;
}

const wipe = async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetAssetCachesForTests();
};

beforeEach(async () => {
  await wipe();
  drive.nodes.clear();
  drive.uploads.length = 0;
  drive.failDownloads = false;
});

describe('PDF pieces', () => {
  it('고른 쪽만 담고 서로의 링크를 유지한다', async () => {
    const source = await makePdf([300, 310, 320], [[1, 2], [1, 3], [3, 1]]);
    const piece = await extractPdfPages(source, [1, 3]);
    const doc = await PDFDocument.load(await piece.arrayBuffer());
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPages().map((p) => p.getWidth())).toEqual([300, 320]);
    // The link to page 2, which was left out, is gone
    expect(await linkTargets(piece)).toEqual([[2], [1]]);
    expect(piece.type).toBe('application/pdf');
  });

  it('노트가 쓰는 조각을 한 번씩만 센다', () => {
    const pages = [pieceRef('a', 'as_1', 1), pieceRef('b', 'as_1', 2), pieceRef('c', 'as_2', 1), { ...pieceRef('d', '', 1), pdfAssetId: undefined }];
    expect(collectNotebookAssetIds({ pages })).toEqual(['as_1', 'as_2']);
  });

  it('이미지 정리 후에도 노트가 쓰는 조각은 남는다', async () => {
    const id = await notebookWithPiece();
    const unused = await savePdfPiece(await extractPdfPages(await makePdf([500]), [1]));
    await db.assets.toCollection().modify({ createdAt: 1 });
    await pruneUnusedAssets(0);
    expect(await getPdfPieceBlob(id)).not.toBeNull();
    expect(await getPdfPieceBlob(unused)).toBeNull();
  });

  it('백업하고 복원하면 조각도 돌아온다', async () => {
    const id = await notebookWithPiece();
    const before = await getAssetRecord(id);
    const backup = await readBackup((await createBackup()).blob);
    await wipe();
    await restoreBackup(backup, { copyExisting: false, settings: false });
    expect((await getNotebookMeta('nb1'))!.pages[1]).toMatchObject({ pdfAssetId: id, pdfPageNumber: 2 });
    expect((await getAssetRecord(id))!.dataUrl).toBe(before!.dataUrl);
  });

  it('저장 공간 화면이 조각을 "사용 안 함"으로 세지 않는다', async () => {
    const id = await notebookWithPiece();
    const size = (await getPdfPieceBlob(id))!.size;
    const usage = (await inspectStorageBreakdown())!;
    expect(usage.orphanAssetsCount).toBe(0);
    expect(usage.imageAssetsBytes).toBe(0);
    expect(usage.uniqueImageAssetCount).toBe(0);
    // Counted as PDF, in the total and for the notebook
    expect(Math.abs(usage.pdfBytes - size)).toBeLessThan(3);
    expect(usage.notebooks[0].pdfBytes).toBe(usage.pdfBytes);
  });
});

describe('PDF pieces on a second device', () => {
  const sync = async () => (await import('../sync/syncEngine.ts')).runIncrementalSync('token');

  it('두 번째 기기가 조각을 내려받는다', async () => {
    const id = await notebookWithPiece();
    const dataUrl = (await getAssetRecord(id))!.dataUrl;
    await sync();
    // The piece is on Drive before the notebook that needs it
    expect(drive.uploads.indexOf(id)).toBeGreaterThanOrEqual(0);
    expect(drive.uploads.indexOf(id)).toBeLessThan(drive.uploads.indexOf('meta.json'));

    await wipe();
    await sync();
    expect((await getNotebookMeta('nb1'))!.pages[0].pdfAssetId).toBe(id);
    expect((await getAssetRecord(id))!.dataUrl).toBe(dataUrl);
  });

  it('내려받지 못한 조각은 다음 동기화에서 다시 받는다', async () => {
    const id = await notebookWithPiece();
    await sync();
    await wipe();
    drive.failDownloads = true;
    await sync();
    expect(await getPdfPieceBlob(id)).toBeNull();
    drive.failDownloads = false;
    await sync();
    expect(await blobToDataUrl((await getPdfPieceBlob(id))!)).toBe((await getAssetRecord(id))!.dataUrl);
  });

  it('이미 있던 노트에 다른 기기가 조각 쪽을 넣어도 내려받는다', async () => {
    await db.notebooks.put(notebook([{ ...pieceRef('p0', '', 1), pdfAssetId: undefined, sourceType: 'template', template: 'blank' }]));
    await sync();
    const deviceB = await Promise.all(db.tables.map(async (t) => [t, await t.toArray()] as const));

    // Device A: gets a piece page
    const id = await savePdfPiece(await extractPdfPages(await makePdf([300]), [1]));
    const meta = (await getNotebookMeta('nb1'))!;
    await db.notebooks.put({ ...meta, pages: [...meta.pages, pieceRef('p1', id, 1)], updatedAt: Date.now() + 10 });
    await sync();

    await wipe();
    for (const [table, rows] of deviceB) await table.bulkPut(rows as never[]);
    await sync();
    expect((await getNotebookMeta('nb1'))!.pages).toHaveLength(2);
    expect(await getPdfPieceBlob(id)).not.toBeNull();
  });
});
