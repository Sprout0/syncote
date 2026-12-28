// @vitest-environment node
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { drawStoredCover } from '../engine/notebookCover.ts';
import type { NotebookMeta } from '../types/schema.ts';

/** A document is known by the text of its file */
interface FakeDoc {
  text: string;
  closed: boolean;
  loadingTask: { destroy: () => Promise<void> };
}
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: ({ data }: { data: Uint8Array }) => {
    const doc: FakeDoc = {
      text: new TextDecoder().decode(data),
      closed: false,
      loadingTask: {
        destroy: async () => {
          doc.closed = true;
        },
      },
    };
    return { promise: Promise.resolve(doc) };
  },
}));
vi.mock('../engine/pdfPieces.ts', () => ({ getPdfPieceBlob: async (id: string) => new Blob([id]) }));
vi.mock('../engine/pageThumbnail.ts', () => ({
  renderPageThumbnail: async (_page: unknown, _data: unknown, doc: FakeDoc) => {
    await new Promise((r) => setTimeout(r, doc.text === 'one' ? 10 : 30));
    if (doc.closed) throw new Error('closed while drawing');
    return doc.text;
  },
}));

it('같은 노트의 표지를 겹쳐 그려도 각자 자기 PDF로 그린다', async () => {
  const withFirst = (piece: string) =>
    ({ id: 'n', pages: [{ pageId: piece, sourceType: 'pdf', pdfPageNumber: 1, pdfAssetId: piece }] }) as unknown as NotebookMeta;
  const drawn = Promise.all(['one', 'two', 'two'].map((piece) => drawStoredCover(withFirst(piece))));
  expect(await drawn).toEqual(['one', 'two', 'two']);
});
