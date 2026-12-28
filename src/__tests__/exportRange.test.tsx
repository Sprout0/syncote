import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportModal } from '../components/editor/ExportModal.tsx';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import { exportFileName, formatPageRange, parsePageRange, MissingPdfPagesError } from '../utils/pageRange.ts';
import { shareFiles } from '../utils/saveFile.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageRef } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGES = 5;

/** Every page links to every page, half of them through a GoTo action (like the diary's tabs) */
async function linkedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = Array.from({ length: PAGES }, () => doc.addPage([600, 400]));
  for (const page of pages) {
    const annots = pages.map((target, i) => {
      const dest = [target.ref, PDFName.of('Fit')];
      return doc.context.register(
        doc.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [10 * i, 0, 10 * i + 9, 9],
          ...(i % 2 ? { A: { S: 'GoTo', D: dest } } : { Dest: dest }),
        }),
      );
    });
    annots.push(
      doc.context.register(
        doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 20, 9, 29], A: { S: 'URI', URI: 'x' } }),
      ),
    );
    page.node.set(PDFName.of('Annots'), doc.context.obj(annots));
  }
  return doc.save();
}

const notebook = (): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id: 'nb',
  title: '수업/노트',
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: false,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: true,
  pages: Array.from(
    { length: PAGES },
    (_, i): PageRef => ({
      pageId: `p${i + 1}`,
      sourceType: 'pdf',
      pdfPageNumber: i + 1,
      widthPt: 600,
      heightPt: 400,
      rotation: 0,
      bookmarked: i === 3,
    }),
  ),
  dateMap: {},
  createdAt: 1,
  updatedAt: 1,
});

/** Links of each page: number of the page they open, 'url', or 'broken' */
async function inspect(bytes: Uint8Array): Promise<{ links: (number | string)[][]; pageObjects: number }> {
  const doc = await PDFDocument.load(bytes);
  const refs = doc.getPages().map((p) => p.ref.toString());
  const links = doc.getPages().map((p) => {
    const annots = p.node.Annots();
    return Array.from({ length: annots?.size() ?? 0 }, (_, i) => {
      const annot = annots!.lookup(i, PDFDict);
      const action = annot.lookupMaybe(PDFName.of('A'), PDFDict);
      if (action?.get(PDFName.of('S')) === PDFName.of('URI')) return 'url';
      const dest = (annot.lookup(PDFName.of('Dest')) ?? action?.lookup(PDFName.of('D'))) as PDFArray;
      const at = refs.indexOf((dest.get(0) as PDFRef).toString());
      return at < 0 ? 'broken' : at + 1;
    });
  });
  const pageObjects = doc.context
    .enumerateIndirectObjects()
    .filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page')).length;
  return { links, pageObjects };
}

describe('PDF export', () => {
  it('keeps the links of the original PDF working in a whole-notebook export', async () => {
    const out = await inspect(await exportNotebookToPdf(notebook(), await linkedPdf(), new Map()));
    expect(out.links).toEqual(Array.from({ length: PAGES }, () => [1, 2, 3, 4, 5, 'url']));
    expect(out.pageObjects).toBe(PAGES);
  });

  it('exports only the chosen pages, without dragging linked pages into the file', async () => {
    const out = await inspect(
      await exportNotebookToPdf(notebook(), await linkedPdf(), new Map(), ['p2', 'p4']),
    );
    // Links to pages that are not in the file are dropped, the others lead to the right page
    expect(out.links).toEqual([[1, 2, 'url'], [1, 2, 'url']]);
    expect(out.pageObjects).toBe(2);
  });
});

describe('page range', () => {
  it('reads what people type', () => {
    expect(parsePageRange('1-3, 8', 10)).toEqual([1, 2, 3, 8]);
    expect(parsePageRange('8,2~4 3', 10)).toEqual([2, 3, 4, 8]);
    expect(parsePageRange('5-', 7)).toEqual([5, 6, 7]);
    expect(parsePageRange('9-20', 10)).toEqual([9, 10]);
  });
  it('says no to anything else', () => {
    for (const text of ['', '0', '11', 'abc', '4-2', '1-2-3']) expect(parsePageRange(text, 10)).toBeNull();
  });
  it('writes pages back in short form for file names', () => {
    expect(formatPageRange([1, 2, 3, 8])).toBe('1-3, 8');
    expect(exportFileName('수업/노트', [3], 5, 'pdf')).toBe('수업_노트 (3쪽).pdf');
    expect(exportFileName('수업/노트', [1, 2, 3, 4, 5], 5, 'pdf')).toBe('수업_노트.pdf');
  });
});

describe('sharing', () => {
  const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
  const withShare = (share: () => Promise<void>) =>
    Object.assign(navigator, { share: vi.fn(share), canShare: () => true });
  afterEach(() => {
    Object.assign(navigator, { share: undefined, canShare: undefined });
  });

  it('tells apart shared, closed by the user, and "needs another tap"', async () => {
    withShare(async () => {});
    expect(await shareFiles([file])).toBe('shared');
    withShare(async () => Promise.reject(new DOMException('', 'AbortError')));
    expect(await shareFiles([file])).toBe('cancelled');
    withShare(async () => Promise.reject(new DOMException('', 'NotAllowedError')));
    expect(await shareFiles([file])).toBe('needs-tap');
  });
});

describe('export dialog', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const click = (s: string) => act(async () => host.querySelector<HTMLElement>(s)!.click());

  const open = () => {
    const buildFiles = vi.fn(async () => [new File(['x'], 'a.pdf')]);
    const onSave = vi.fn();
    act(() =>
      root.render(
        <ExportModal
          notebook={notebook()}
          currentPageNumber={3}
          buildFiles={buildFiles}
          onSave={onSave}
          onShare={vi.fn()}
          canShare={false}
          onClose={() => {}}
        />,
      ),
    );
    return { buildFiles, onSave };
  };

  it('exports the whole notebook as PDF by default, like before', async () => {
    const { buildFiles, onSave } = open();
    await click('#btn-export-save');
    expect(buildFiles).toHaveBeenCalledWith([1, 2, 3, 4, 5], 'pdf', expect.any(Function));
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('exports the current page as an image', async () => {
    const { buildFiles } = open();
    await click('#export-range-current');
    await click('#export-format-image');
    await click('#btn-export-save');
    expect(buildFiles).toHaveBeenCalledWith([3], 'image', expect.any(Function));
  });

  it('받지 못한 쪽이 있으면 어느 쪽인지 알린다', async () => {
    const { buildFiles, onSave } = open();
    buildFiles.mockRejectedValueOnce(new MissingPdfPagesError([2, 3]));
    await click('#btn-export-save');
    expect(onSave).not.toHaveBeenCalled();
    expect(host.querySelector('#export-status')!.textContent).toContain('2-3쪽');
    expect(host.querySelector('#export-status')!.textContent).toContain('동기화');
  });

  it('exports bookmarked pages, and cannot export a wrong range', async () => {
    const { buildFiles } = open();
    await click('#export-range-custom');
    expect(host.querySelector<HTMLButtonElement>('#btn-export-save')!.disabled).toBe(true);
    await click('#export-range-bookmarked');
    await click('#btn-export-save');
    expect(buildFiles).toHaveBeenCalledWith([4], 'pdf', expect.any(Function));
  });
});
