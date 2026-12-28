import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { computeStrokeBBox } from '../engine/inkRenderer.ts';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import { extractPdfLinks } from '../engine/pdfLoader.ts';
import { KOREAN_HOLIDAYS_2027, generateSampleDiaryPdf, weekRowLabels } from '../engine/sampleDiary.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageData } from '../types/schema.ts';
import { insertTemplatePageAfter } from '../utils/pageOps.ts';

describe('week numbers beside the month calendar', () => {
  it('never shows the same number twice in a month, in any year', () => {
    for (const year of [2026, 2027, 2028]) {
      for (let month0 = 0; month0 < 12; month0 += 1) {
        const labels = weekRowLabels(year, month0);
        const shown = labels.filter((l) => l !== null);
        expect(new Set(shown).size, `${year}-${month0 + 1}`).toBe(shown.length);
        expect(shown.length).toBeGreaterThanOrEqual(labels.length - 1);
      }
    }
  });

  it('leaves the last row empty only when the month ends on a Sunday', () => {
    expect(weekRowLabels(2027, 0).at(-1)).toBeNull(); // 31 January 2027 is a Sunday
    expect(weekRowLabels(2027, 2)).not.toContain(null);
    expect(weekRowLabels(2027, 1)).toEqual(['W05', 'W06', 'W07', 'W08', null].map((l) => l && expect.stringMatching(/^W\d\d$/)));
  });
});

/** Each link on a page as [left, bottom, right, top] → 1-based target page number */
function pageLinkTargets(doc: PDFDocument, pageIdx: number) {
  const refs = doc.getPages().map((p) => p.ref.toString());
  const annots = doc.getPages()[pageIdx].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  const out: { rect: number[]; target: number }[] = [];
  for (let i = 0; annots && i < annots.size(); i += 1) {
    const dict = annots.lookupMaybe(i, PDFDict);
    const dest = dict?.lookupMaybe(PDFName.of('Dest'), PDFArray);
    const rect = dict?.lookupMaybe(PDFName.of('Rect'), PDFArray);
    if (!dest || !rect) continue;
    out.push({
      rect: rect.asArray().map((n) => Number(n.toString())),
      target: refs.indexOf(dest.get(0).toString()) + 1,
    });
  }
  return out;
}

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
  it('generates the 86-page 2027 landscape diary with full 365-day dateMap, Korean holidays, and hyperlinks', async () => {
    const {
      pdfBytes,
      dailyPageNumber,
      dateMapByPdfPage,
      pageCount,
    } = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'));

    expect(pageCount).toBe(86);
    expect(dailyPageNumber).toBe(33);
    expect(pdfBytes.byteLength).toBeGreaterThan(50_000);
    expect(pdfBytes.byteLength).toBeLessThan(1_500_000);

    // Every 2027 day maps into weekly pages 28..80 (after 3 intro pages + 12 × calendar & habit pages)
    expect(dateMapByPdfPage['2027-01-01']).toBe(28);
    expect(dateMapByPdfPage['2027-02-07']).toBe(33);
    expect(dateMapByPdfPage['2027-12-31']).toBe(80);
    expect(Object.keys(KOREAN_HOLIDAYS_2027)).toHaveLength(24);

    let covered2027Days = 0;
    const cursor = new Date(Date.UTC(2027, 0, 1));
    while (cursor.getUTCFullYear() === 2027) {
      const key = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(cursor.getUTCDate()).padStart(2, '0')}`;
      const mapped = dateMapByPdfPage[key];
      expect(mapped).toBeGreaterThanOrEqual(28);
      expect(mapped).toBeLessThanOrEqual(80);
      covered2027Days += 1;
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    expect(covered2027Days).toBe(365);

    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(86);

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
      } else if (idx === 1) {
        // Key dates: 14 tabs + yearly button + 12 month headers + 365 date cells
        expect(links).toBe(14 + 1 + 12 + 365);
      } else if (idx >= 3 && idx <= 26 && idx % 2 === 1) {
        // Monthly calendars: 14 tabs + week strip + every date number + habit page button
        expect(links).toBeGreaterThanOrEqual(14 + 5 + 28 + 1);
      } else if (idx >= 3 && idx <= 26) {
        // Monthly habit & mood pages: 14 tabs + calendar button + prev/next
        expect(links).toBeGreaterThanOrEqual(14 + 2);
      } else if (idx >= 27 && idx <= 79) {
        // Weekly pages: 14 tabs + month button + prev/next + day headers
        expect(links).toBeGreaterThanOrEqual(14 + 1 + 1 + 3);
      }
    });

    // February calendar (page 6): the "7" (Sunday, 설날) jumps to the week of Feb 1–7 (page 33)
    const febLinks = pageLinkTargets(loaded, 5);
    expect(febLinks.filter((l) => l.target === 33).length).toBeGreaterThanOrEqual(8); // week strip + Feb 1..7
    expect(febLinks.some((l) => l.target === 7)).toBe(true); // its habit & mood page
    // Weekly page of Jan 25–31 links Jan days to January; the week of Feb 1 links to February
    expect(pageLinkTargets(loaded, 31).some((l) => l.target === 4)).toBe(true);
    expect(pageLinkTargets(loaded, 32).some((l) => l.target === 6)).toBe(true);
    // Six memo pages, each with 1..6 buttons
    expect(pageLinkTargets(loaded, 85).filter((l) => l.target >= 81).length).toBeGreaterThanOrEqual(6);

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

    const tinyJpgUrl =
      'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCrRRRX7gfm5//Z';
    const tinyPngUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVR4nGMU2Nm4hYECwESJ5lEDRg0YNWAwGQAAV5MCHt+FsbIAAAAASUVORK5CYII=';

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
      elements: [
        {
          id: 'img_jpg_1',
          kind: 'image',
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          rotation: 0,
          dataUrl: tinyJpgUrl,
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
      elements: [
        {
          id: 'img_png_1',
          kind: 'image',
          x: 0.5,
          y: 0.4,
          w: 0.2,
          h: 0.2,
          rotation: 90,
          dataUrl: tinyPngUrl,
        },
      ],
    });

    const exportedBytes = await exportNotebookToPdf(notebook, pdfBytes, pagesMap);
    expect(exportedBytes.byteLength).toBeGreaterThan(20_000);

    const reloaded = await PDFDocument.load(exportedBytes);
    expect(reloaded.getPageCount()).toBe(6);

    // Verify both compressed JPEG and RGBA PNG images were embedded in exported pages
    const checkHasXObject = (pageIdx: number) => {
      const resources = reloaded.getPage(pageIdx).node.lookupMaybe(PDFName.of('Resources'), PDFDict);
      const xObj = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      return Boolean(xObj && xObj.keys().length > 0);
    };
    expect(checkHasXObject(4)).toBe(true); // pg_21 moved to index 4 after cornell template inserted after idx 2
    expect(checkHasXObject(3)).toBe(true); // cornell template page at index 3
  });

  it('round-trips exported user page links through pdf.js extractPdfLinks', async () => {
    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_link_rt',
      title: 'Link Roundtrip',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#334155',
      viewMode: 'single',
      hasSourcePdf: false,
      pages: [
        { pageId: 'pg_1', sourceType: 'template', template: 'blank', widthPt: 600, heightPt: 800, rotation: 0 },
        { pageId: 'pg_2', sourceType: 'template', template: 'lined', widthPt: 600, heightPt: 800, rotation: 0 },
      ],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    };

    const pagesMap = new Map<string, PageData>([
      [
        'pg_1',
        {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: 'pg_1',
          notebookId: notebook.id,
          revision: 1,
          updatedAt: 1,
          strokes: [],
          elements: [
            { id: 'area_to_2', kind: 'link', x: 0.15, y: 0.25, w: 0.3, h: 0.1, rotation: 0, linkPageId: 'pg_2' },
          ],
        },
      ],
      [
        'pg_2',
        {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: 'pg_2',
          notebookId: notebook.id,
          revision: 1,
          updatedAt: 1,
          strokes: [],
          elements: [
            {
              id: 'el_to_1',
              kind: 'tape',
              x: 0.5,
              y: 0.6,
              w: 0.25,
              h: 0.08,
              rotation: 0,
              color: '#0f766e',
              pattern: 'solid',
              revealed: false,
              linkPageId: 'pg_1',
            },
          ],
        },
      ],
    ]);

    const bytes = await exportNotebookToPdf(notebook, null, pagesMap);
    const prevWorkerSrc = pdfjsLib.GlobalWorkerOptions.workerSrc;
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
    const task = pdfjsLib.getDocument({ data: bytes, useSystemFonts: true });
    try {
      const doc = await task.promise;
      const p1Links = await extractPdfLinks(doc, 1, 0);
      expect(p1Links).toHaveLength(1);
      expect(p1Links[0].targetPdfPageNumber).toBe(2);
      expect(p1Links[0].x).toBeCloseTo(0.15, 3);
      expect(p1Links[0].y).toBeCloseTo(0.25, 3);
      expect(p1Links[0].w).toBeCloseTo(0.3, 3);
      expect(p1Links[0].h).toBeCloseTo(0.1, 3);

      const p2Links = await extractPdfLinks(doc, 2, 0);
      expect(p2Links).toHaveLength(1);
      expect(p2Links[0].targetPdfPageNumber).toBe(1);
      expect(p2Links[0].x).toBeCloseTo(0.5, 3);
      expect(p2Links[0].y).toBeCloseTo(0.6, 3);
      expect(p2Links[0].w).toBeCloseTo(0.25, 3);
      expect(p2Links[0].h).toBeCloseTo(0.08, 3);
    } finally {
      await task.destroy();
      pdfjsLib.GlobalWorkerOptions.workerSrc = prevWorkerSrc;
    }
  });
});
