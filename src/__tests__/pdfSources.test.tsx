import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePdfSources } from '../components/editor/usePdfSources.ts';
import { getPdfPieceBlob } from '../engine/pdfPieces.ts';
import { useAppStore } from '../store/useAppStore.ts';
import type { NotebookMeta, PageRef } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../engine/pdfPieces.ts', () => ({ getPdfPieceBlob: vi.fn() }));
vi.mock('../engine/pdfLoader.ts', async (original) => ({
  ...(await original<typeof import('../engine/pdfLoader.ts')>()),
  loadPdfDocument: async (key: string) => ({ key }),
}));

it('동기화한 뒤에는 아직 없던 조각만 다시 읽는다', async () => {
  const arrived = new Set(['one']);
  const read = vi.mocked(getPdfPieceBlob).mockImplementation(async (id) => (arrived.has(id) ? new Blob([id]) : null));
  const page = (id: string): PageRef => ({ pageId: id, sourceType: 'pdf', pdfPageNumber: 1, pdfAssetId: id, widthPt: 1, heightPt: 1, rotation: 0 });
  const nb = { id: 'n', hasSourcePdf: false, pages: [page('one'), page('two')] } as unknown as NotebookMeta;
  let shown: boolean[] = [];
  const Probe = () => {
    const { docFor } = usePdfSources(nb);
    shown = nb.pages.map((p) => docFor(p) !== null);
    return null;
  };
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  await vi.waitFor(() => expect(shown).toEqual([true, false]));
  read.mockClear();
  arrived.add('two');
  await act(async () => useAppStore.setState({ lastSyncedAt: 123 }));
  await vi.waitFor(() => expect(shown).toEqual([true, true]));
  expect(read.mock.calls).toEqual([['two']]);
  act(() => root.unmount());
});
