import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { computeStrokeBBox } from '../engine/inkRenderer.ts';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import { KOREAN_HOLIDAYS_2027, generateSampleDiaryPdf } from '../engine/sampleDiary.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageData } from '../types/schema.ts';
import { insertTemplatePageAfter } from '../utils/pageOps.ts';

function countPageLinks(page: ReturnType<PDFDocument['getPages']>[number]): number {
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) return 0;
  let count = 0;
  for (let i = 0; i < annots.size(); i += 1) {
    const dict = annots.lookupMaybe(i, PDFDict);
    if (dict?.lookup(PDFName.of('Subtype')) === PDFName.of('Link')) {
      count += 1;
    }
  }
  return count;
}

describe('sampleDiary & pdfExport', () => {
  it('generates the 71-page 2027 landscape diary with full 365-day dateMap, Korean holidays, and hyperlinks', async () => {
    const {
      pdfBytes,
      dailyPageNumber,
      dateMapByPdfPage,
      pageCount,
    } = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'));

    expect(pageCount).toBe(71);
    expect(dailyPageNumber).toBe(21);
    expect(pdfBytes.byteLength).toBeGreaterThan(50_000);
    expect(pdfBytes.byteLength).toBeLessThan(1_500_000);

    // Every 2027 day maps into weekly pages 16..68
    expect(dateMapByPdfPage['2027-01-01']).toBe(16);
    expect(dateMapByPdfPage['2027-02-07']).toBe(21);
    expect(dateMapByPdfPage['2027-12-31']).toBe(68);
    expect(Object.keys(KOREAN_HOLIDAYS_2027)).toHaveLength(24);

    let covered2027Days = 0;
    const cursor = new Date(Date.UTC(2027, 0, 1));
    while (cursor.getUTCFullYear() === 2027) {
      const key = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(cursor.getUTCDate()).padStart(2, '0')}`;
      const mapped = dateMapByPdfPage[key];
      expect(mapped).toBeGreaterThanOrEqual(16);
      expect(mapped).toBeLessThanOrEqual(68);
      covered2027Days += 1;
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    expect(covered2027Days).toBe(365);

    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(71);

    const pages = loaded.getPages();
    pages.forEach((p, idx) => {
      const size = p.getSize();
      expect(Math.round(size.width)).toBe(1024);
      expect(Math.round(size.height)).toBe(768);
      const links = countPageLinks(p);
      expect(links).toBeGreaterThanOrEqual(14);
      if (idx === 2) {
        // Yearly Plan page: 14 tabs + 12 month cards + back button
        expect(links).toBeGreaterThanOrEqual(26);
      } else if (idx >= 3 && idx <= 14) {
        // Monthly pages: 14 tabs + 5 or 6 week strip links
        expect(links).toBeGreaterThanOrEqual(19);
      } else if (idx >= 15 && idx <= 67) {
        // Weekly pages: 14 tabs + WEEKLY header back link + prev/next week links
        expect(links).toBeGreaterThanOrEqual(15);
      }
    });

    // Outside 2027 falls back cleanly to cover page 1
    const fallback = await generateSampleDiaryPdf(new Date('2026-12-10T12:00:00Z'));
    expect(fallback.dailyPageNumber).toBe(1);
  });

  it('exports combined PDF + inserted template page + fountain and highlighter strokes cleanly', async () => {
    const { pdfBytes } = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'));
    const basePages = [1, 4, 16, 21, 69].map((num) => ({
      pageId: `pg_${num}`,
      sourceType: 'pdf' as const,
      pdfPageNumber: num,
      widthPt: 1024,
      heightPt: 768,
      rotation: (num === 4 ? 90 : 0) as 0 | 90 | 180 | 270,
    }));

    const { pages: withTemplate, inserted } = insertTemplatePageAfter(
      basePages,
      2,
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
      coverColor: '#334155',
      viewMode: 'single',
      hasSourcePdf: true,
      pages: withTemplate,
      dateMap: { '2027-02-07': 'pg_21' },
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

    pagesMap.set('pg_21', {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_21',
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
    expect(exportedBytes.byteLength).toBeGreaterThan(20_000);

    const reloaded = await PDFDocument.load(exportedBytes);
    expect(reloaded.getPageCount()).toBe(6);
  });
});
