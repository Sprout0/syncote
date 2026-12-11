import { describe, expect, it } from 'vitest';
import type { PageRef } from '../types/schema.ts';
import {
  duplicatePageRef,
  getEffectivePageDimensionsPt,
  insertTemplatePageAfter,
  normalizePointToPage,
  reorderPages,
  rotateClockwise,
} from '../utils/pageOps.ts';

describe('schema & page operations', () => {
  const samplePages: PageRef[] = [
    { pageId: 'p1', sourceType: 'pdf', pdfPageNumber: 1, widthPt: 600, heightPt: 800, rotation: 0 },
    { pageId: 'p2', sourceType: 'pdf', pdfPageNumber: 2, widthPt: 600, heightPt: 800, rotation: 0 },
    { pageId: 'p3', sourceType: 'template', template: 'dot', widthPt: 600, heightPt: 800, rotation: 0 },
  ];

  it('reorders pages cleanly without mutating original array', () => {
    const moved = reorderPages(samplePages, 0, 2);
    expect(moved.map((p) => p.pageId)).toEqual(['p2', 'p3', 'p1']);
    expect(samplePages.map((p) => p.pageId)).toEqual(['p1', 'p2', 'p3']);
  });

  it('cycles page rotations 0 -> 90 -> 180 -> 270 -> 0 and swaps effective dimensions on 90/270', () => {
    expect(rotateClockwise(0)).toBe(90);
    expect(rotateClockwise(90)).toBe(180);
    expect(rotateClockwise(180)).toBe(270);
    expect(rotateClockwise(270)).toBe(0);

    const dims90 = getEffectivePageDimensionsPt({ ...samplePages[0], rotation: 90 });
    expect(dims90).toEqual({ widthPt: 800, heightPt: 600 });
    const dims180 = getEffectivePageDimensionsPt({ ...samplePages[0], rotation: 180 });
    expect(dims180).toEqual({ widthPt: 600, heightPt: 800 });
  });

  it('inserts template page after target index inheriting page size and duplicates cleanly', () => {
    const { pages: afterInsert, inserted } = insertTemplatePageAfter(samplePages, 1, 'cornell');
    expect(afterInsert).toHaveLength(4);
    expect(afterInsert[2].pageId).toBe(inserted.pageId);
    expect(inserted.template).toBe('cornell');
    expect(inserted.widthPt).toBe(600);

    const { pages: afterDup, duplicated } = duplicatePageRef(afterInsert, 0);
    expect(afterDup).toHaveLength(5);
    expect(duplicated?.pageId).not.toBe('p1');
    expect(duplicated?.pdfPageNumber).toBe(1);
  });

  it('clamps normalized pointer coordinates and pressure into [0, 1]', () => {
    const rect = { left: 100, top: 200, width: 400, height: 800 };
    const inside = normalizePointToPage(300, 600, rect, 0.72, 1000, 1025);
    expect(inside).toEqual({ x: 0.5, y: 0.5, p: 0.72, t: 25 });

    const outOfBounds = normalizePointToPage(50, 1200, rect, 0, 1000, 1050);
    expect(outOfBounds.x).toBe(0);
    expect(outOfBounds.y).toBe(1);
    expect(outOfBounds.p).toBe(0.5); // default pressure fallback when 0 reported
  });
});
