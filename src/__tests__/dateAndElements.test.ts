import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildSequentialDateMap, parseDateFromText } from '../engine/dateDetect.ts';
import {
  createInitialSPenHoverState,
  isSPenHoverButtonSignal,
  isSPenSideButtonEraser,
  stepSPenHoverMove,
} from '../engine/gestures.ts';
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

  it('detects Android Chrome S Pen hover side-button signal (buttons>0 with pressure=0)', () => {
    expect(isSPenHoverButtonSignal({ pointerType: 'pen', buttons: 1, pressure: 0 })).toBe(true);
    expect(isSPenHoverButtonSignal({ pointerType: 'pen', buttons: 2, pressure: 0 })).toBe(true);
    expect(isSPenHoverButtonSignal({ pointerType: 'pen', buttons: 1, pressure: 0.4 })).toBe(false);
    expect(isSPenHoverButtonSignal({ pointerType: 'pen', buttons: 0, pressure: 0 })).toBe(false);
    expect(isSPenHoverButtonSignal({ pointerType: 'mouse', buttons: 1, pressure: 0 })).toBe(false);
  });

  it('drives S Pen hover state machine cleanly across off, hover-toggle, and hover-erase modes', () => {
    // 1. Default 'off' mode always ignores hover signals
    let step = stepSPenHoverMove(
      createInitialSPenHoverState(),
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 10, clientY: 10 },
      'off',
      500,
    );
    expect(step.action.kind).toBe('none');

    // 2. 'hover-toggle': quick hover click toggles, movement never erases, contact does not erase
    let s = createInitialSPenHoverState();
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'hover-toggle',
      1000,
    );
    expect(step.action.kind).toBe('hover-armed');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 128, clientY: 100 },
      'hover-toggle',
      1100,
    );
    expect(step.action.kind).toBe('hover-armed');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 128, clientY: 100 },
      'hover-toggle',
      1150,
    );
    expect(step.action.kind).toBe('toggle-eraser');
    expect(step.nextState.active).toBe(false);

    // Post-stroke cooldown suppresses stray hover signal within 120ms of pen-up
    const cooledState = { ...createInitialSPenHoverState(), lastPenUpTs: 1000 };
    step = stepSPenHoverMove(
      cooledState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'hover-toggle',
      1050,
    );
    expect(step.action.kind).toBe('none');

    step = stepSPenHoverMove(
      cooledState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'hover-toggle',
      1200,
    );
    expect(step.action.kind).toBe('hover-armed');

    // 3. 'hover-erase': starts erasing immediately on hover button, sweeps, and commits without toggling
    s = createInitialSPenHoverState();
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'hover-erase',
      2000,
    );
    expect(step.action.kind).toBe('erase-start');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 120, clientY: 100 },
      'hover-erase',
      2060,
    );
    expect(step.action.kind).toBe('erase-move');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 135, clientY: 100 },
      'hover-erase',
      2140,
    );
    expect(step.action).toEqual({ kind: 'erase-end', commit: true });

    // Cooldown also applies to hover-erase right after pen-up
    step = stepSPenHoverMove(
      { ...createInitialSPenHoverState(), lastPenUpTs: 2500 },
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 50, clientY: 50 },
      'hover-erase',
      2550,
    );
    expect(step.action.kind).toBe('none');

    // 4. 'hover-erase' hover-to-glass contact transitions seamlessly through erase-move -> erase-end
    s = createInitialSPenHoverState();
    s = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 50, clientY: 50 },
      'hover-erase',
      3000,
    ).nextState;
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0.4, clientX: 52, clientY: 50 },
      'hover-erase',
      3040,
    );
    expect(step.action.kind).toBe('erase-move');
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 52, clientY: 50 },
      'hover-erase',
      3100,
    );
    expect(step.action).toEqual({ kind: 'erase-end', commit: true });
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
