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

  it('drives S Pen hover state machine cleanly across auto click toggle, hover sweep erase, contact bridge, and modes', () => {
    // 1. Quick hover click in auto mode toggles eraser
    let s = createInitialSPenHoverState();
    let step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'auto',
      1000,
    );
    expect(step.action.kind).toBe('hover-armed');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 102, clientY: 101 },
      'auto',
      1150,
    );
    expect(step.action.kind).toBe('toggle-eraser');
    expect(step.nextState.active).toBe(false);

    // 2. Post-stroke cooldown ignores stray btns:1 pressure:0 right after pen-up
    const cooledState = { ...createInitialSPenHoverState(), lastPenUpTs: 1000 };
    step = stepSPenHoverMove(
      cooledState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'auto',
      1050,
    );
    expect(step.action.kind).toBe('none');

    step = stepSPenHoverMove(
      cooledState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'auto',
      1200,
    );
    expect(step.action.kind).toBe('hover-armed');

    // 3. Hover sweep >= 14px in auto mode starts and commits hover erase
    s = createInitialSPenHoverState();
    s = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'auto',
      2000,
    ).nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 120, clientY: 100 },
      'auto',
      2060,
    );
    expect(step.action.kind).toBe('erase-start');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 135, clientY: 100 },
      'auto',
      2100,
    );
    expect(step.action.kind).toBe('erase-move');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 135, clientY: 100 },
      'auto',
      2140,
    );
    expect(step.action).toEqual({ kind: 'erase-end', commit: true });

    // 4. Hover-to-glass contact transitions directly to erase-start -> erase-end
    s = createInitialSPenHoverState();
    s = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 50, clientY: 50 },
      'auto',
      3000,
    ).nextState;
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0.4, clientX: 52, clientY: 50 },
      'auto',
      3040,
    );
    expect(step.action.kind).toBe('erase-start');
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 52, clientY: 50 },
      'auto',
      3100,
    );
    expect(step.action).toEqual({ kind: 'erase-end', commit: true });

    // 5. Explicit modes: hover-toggle, hover-erase, off
    s = createInitialSPenHoverState();
    s = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 10, clientY: 10 },
      'hover-toggle',
      4000,
    ).nextState;
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 38, clientY: 10 },
      'hover-toggle',
      4100,
    );
    expect(step.action.kind).toBe('hover-armed');
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 38, clientY: 10 },
      'hover-toggle',
      4200,
    );
    expect(step.action.kind).toBe('toggle-eraser');

    step = stepSPenHoverMove(
      createInitialSPenHoverState(),
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 10, clientY: 10 },
      'hover-erase',
      5000,
    );
    expect(step.action.kind).toBe('erase-start');

    step = stepSPenHoverMove(
      createInitialSPenHoverState(),
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 10, clientY: 10 },
      'off',
      6000,
    );
    expect(step.action.kind).toBe('none');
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
