import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { computeStrokeBBox } from '../engine/inkRenderer.ts';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import { generateSampleDiaryPdf } from '../engine/sampleDiary.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageData } from '../types/schema.ts';
import { insertTemplatePageAfter } from '../utils/pageOps.ts';

describe('sampleDiary & pdfExport', () => {
  it('generates a valid 5-page hyperlinked sample diary PDF with clickable /Annot /Link dictionaries', async () => {
    const { pdfBytes, dailyPageNumber } = await generateSampleDiaryPdf(
      new Date('2026-12-10T10:00:00Z'),
    );
    expect(dailyPageNumber).toBe(4);
    expect(pdfBytes.byteLength).toBeGreaterThan(2000);

    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(5);

    let totalLinkAnnots = 0;
    for (const page of loaded.getPages()) {
      const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;
      for (let i = 0; i < annots.size(); i += 1) {
        const dict = annots.lookupMaybe(i, PDFDict);
        const subtype = dict?.lookup(PDFName.of('Subtype'));
        if (subtype === PDFName.of('Link')) {
          totalLinkAnnots += 1;
        }
      }
    }
    expect(totalLinkAnnots).toBeGreaterThanOrEqual(20);
  });

  it('exports combined PDF + inserted template page + fountain and highlighter strokes cleanly', async () => {
    const { pdfBytes } = await generateSampleDiaryPdf(new Date('2026-12-10T10:00:00Z'));
    const basePages = [1, 2, 3, 4, 5].map((num) => ({
      pageId: `pg_${num}`,
      sourceType: 'pdf' as const,
      pdfPageNumber: num,
      widthPt: 595.28,
      heightPt: 841.89,
      rotation: (num === 2 ? 90 : 0) as 0 | 90 | 180 | 270,
    }));

    const { pages: withTemplate, inserted } = insertTemplatePageAfter(
      basePages,
      3,
      'cornell',
    );

    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_export_test',
      title: 'Export Verification Notebook',
      folderId: null,
      tags: ['test'],
      favorite: false,
      isPrimaryDiary: true,
      coverColor: '#2c3e50',
      viewMode: 'single',
      hasSourcePdf: true,
      pages: withTemplate,
      dateMap: { '2026-12-10': 'pg_4' },
      createdAt: 1,
      updatedAt: 1,
    };

    const pagesMap = new Map<string, PageData>();
    const penPts = [
      { x: 0.2, y: 0.2, p: 0.5, t: 0 },
      { x: 0.4, y: 0.25, p: 0.7, t: 25 },
      { x: 0.6, y: 0.3, p: 0.4, t: 55 },
    ];
    const hlPts = [
      { x: 0.15, y: 0.5, p: 0.5, t: 0 },
      { x: 0.75, y: 0.51, p: 0.5, t: 40 },
    ];

    pagesMap.set('pg_4', {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_4',
      notebookId: notebook.id,
      revision: 1,
      updatedAt: 10,
      strokes: [
        {
          id: 's1',
          tool: 'fountain',
          color: '#1e293b',
          size: 4,
          opacity: 1,
          points: penPts,
          bbox: computeStrokeBBox(penPts, 4),
        },
        {
          id: 's2',
          tool: 'highlighter',
          color: '#fde047',
          size: 22,
          opacity: 0.38,
          straightLine: true,
          points: hlPts,
          bbox: computeStrokeBBox(hlPts, 22),
        },
      ],
    });

    pagesMap.set(inserted.pageId, {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: inserted.pageId,
      notebookId: notebook.id,
      revision: 1,
      updatedAt: 10,
      strokes: [
        {
          id: 's3',
          tool: 'ballpoint',
          color: '#1d4ed8',
          size: 3,
          opacity: 1,
          points: penPts,
          bbox: computeStrokeBBox(penPts, 3),
        },
      ],
    });

    const exportedBytes = await exportNotebookToPdf(notebook, pdfBytes, pagesMap);
    expect(exportedBytes.byteLength).toBeGreaterThan(pdfBytes.byteLength);

    const reloaded = await PDFDocument.load(exportedBytes);
    expect(reloaded.getPageCount()).toBe(6);
  });
});
