import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildSequentialDateMap, parseDateFromText } from '../engine/dateDetect.ts';
import { isSPenSideButtonEraser } from '../engine/gestures.ts';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type MaskingTapeElement,
  type NotebookMeta,
  type PageData,
  type PageRef,
  type StickerElement,
  type TextElement,
} from '../types/schema.ts';

describe('dateDetect, S Pen barrel button & elements PDF export', () => {
  it('parses ISO, Korean, and English dates cleanly', () => {
    expect(parseDateFromText('DATE: 2026-12-11 Daily Planner', 2026)).toBe('2026-12-11');
    expect(parseDateFromText('2026년 3월 5일 일정', 2026)).toBe('2026-03-05');
    expect(parseDateFromText('12월 25일 크리스마스', 2026)).toBe('2026-12-25');
    expect(parseDateFromText('December 11, 2026 Notes', 2026)).toBe('2026-12-11');
    expect(parseDateFromText('Dec 4 Todo', 2026)).toBe('2026-12-04');
  });

  it('builds sequential date maps across pages forward from an anchor date', () => {
    const pages: PageRef[] = ['p1', 'p2', 'p3', 'p4'].map((pageId) => ({
      pageId,
      sourceType: 'template',
      template: 'lined',
      widthPt: 595.28,
      heightPt: 841.89,
      rotation: 0,
    }));
    const map = buildSequentialDateMap(pages, 1, '2026-12-30', 1);
    expect(map).toEqual({
      '2026-12-30': 'p2',
      '2026-12-31': 'p3',
      '2027-01-01': 'p4',
    });
  });

  it('detects Galaxy S Pen barrel button and W3C eraser end while ignoring mouse right-click', () => {
    expect(isSPenSideButtonEraser({ pointerType: 'pen', button: 2, buttons: 2 })).toBe(true);
    expect(isSPenSideButtonEraser({ pointerType: 'pen', button: 0, buttons: 2 })).toBe(true);
    expect(isSPenSideButtonEraser({ pointerType: 'pen', button: 5, buttons: 32 })).toBe(true);
    expect(isSPenSideButtonEraser({ pointerType: 'mouse', button: 2, buttons: 2 })).toBe(false);
    expect(isSPenSideButtonEraser({ pointerType: 'pen', button: 0, buttons: 1 })).toBe(false);
  });

  it('exports template page containing text, vector sticker, and masking tape elements', async () => {
    const pageRef: PageRef = {
      pageId: 'pg_m2',
      sourceType: 'template',
      template: 'grid',
      widthPt: 595.28,
      heightPt: 841.89,
      rotation: 0,
    };

    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_m2',
      title: 'Milestone 2 Export',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#2c3e50',
      viewMode: 'single',
      hasSourcePdf: false,
      pages: [pageRef],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    };

    const textEl: TextElement = {
      id: 'el_t1',
      kind: 'text',
      x: 0.1,
      y: 0.1,
      w: 0.4,
      h: 0.12,
      rotation: 0,
      mode: 'checklist',
      text: '',
      checklist: [{ id: 'c1', text: 'Task 1', checked: true }],
      fontFamily: 'sans',
      fontSize: 16,
      color: '#1e293b',
      backgroundColor: '#fef9c3',
      bold: true,
      italic: false,
      align: 'left',
    };

    const tapeEl: MaskingTapeElement = {
      id: 'el_tape1',
      kind: 'tape',
      x: 0.1,
      y: 0.3,
      w: 0.35,
      h: 0.05,
      rotation: 0,
      color: '#f59e0b',
      pattern: 'study',
      revealed: false,
    };

    const vecSticker: StickerElement = {
      id: 'el_stk1',
      kind: 'sticker',
      x: 0.6,
      y: 0.2,
      w: 0.15,
      h: 0.15,
      rotation: 0,
      stickerKind: 'strokes',
      strokes: [
        {
          id: 'st1',
          tool: 'fountain',
          color: '#0f766e',
          size: 10,
          opacity: 1,
          points: [
            { x: 0.2, y: 0.5, p: 0.5, t: 0 },
            { x: 0.4, y: 0.8, p: 0.5, t: 20 },
            { x: 0.8, y: 0.2, p: 0.5, t: 40 },
          ],
          bbox: [0.15, 0.15, 0.85, 0.85],
        },
      ],
    };

    const pagesMap = new Map<string, PageData>([
      [
        'pg_m2',
        {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: 'pg_m2',
          notebookId: 'nb_m2',
          revision: 1,
          updatedAt: 2,
          strokes: [],
          elements: [textEl, tapeEl, vecSticker],
        },
      ],
    ]);

    const pdfBytes = await exportNotebookToPdf(notebook, null, pagesMap);
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    const reloaded = await PDFDocument.load(pdfBytes);
    expect(reloaded.getPageCount()).toBe(1);
  });
});
