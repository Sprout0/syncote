import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildSequentialDateMap, parseDateFromText } from '../engine/dateDetect.ts';
import { applyPartialEraser } from '../engine/eraser.ts';
import {
  SPEN_HOVER_LEAVE_GRACE_MS,
  createInitialSPenHoverState,
  isSPenContactArmed,
  isSPenHoverButtonSignal,
  isSPenSideButtonEraser,
  markSPenHoverLeave,
  stepSPenHoverMove,
} from '../engine/gestures.ts';
import { computeResizedElementBox, findHitElementAtPoint } from '../engine/lasso.ts';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type ImageElement,
  type MaskingTapeElement,
  type NotebookMeta,
  type PageData,
  type PageElement,
  type PageRef,
  type StickerElement,
  type Stroke,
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

  it('drives S Pen hover state machine cleanly across off, toggle (rising-edge), and contact-erase modes', () => {
    // 1. Default 'off' mode always ignores hover signals
    let step = stepSPenHoverMove(
      createInitialSPenHoverState(),
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 10, clientY: 10 },
      'off',
      500,
    );
    expect(step.action.kind).toBe('none');

    // 2. 'toggle': fires toggle-eraser on rising edge immediately, stays latched while held, re-arms on release
    let s = createInitialSPenHoverState();
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'toggle',
      1000,
    );
    expect(step.action.kind).toBe('toggle-eraser');
    expect(step.nextState.active).toBe(true);
    s = step.nextState;

    // Repeated move frames while button remains held do not re-trigger
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 128, clientY: 100 },
      'toggle',
      1100,
    );
    expect(step.action.kind).toBe('none');
    s = step.nextState;

    // Release re-arms cleanly
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 128, clientY: 100 },
      'toggle',
      1150,
    );
    expect(step.action.kind).toBe('none');
    expect(step.nextState.active).toBe(false);

    // Second press toggles back
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 128, clientY: 100 },
      'toggle',
      1250,
    );
    expect(step.action.kind).toBe('toggle-eraser');

    // Post-stroke cooldown suppresses stray hover signal within 120ms of pen-up
    const cooledState = { ...createInitialSPenHoverState(), lastPenUpTs: 1000 };
    step = stepSPenHoverMove(
      cooledState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'toggle',
      1050,
    );
    expect(step.action.kind).toBe('none');

    step = stepSPenHoverMove(
      cooledState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'toggle',
      1200,
    );
    expect(step.action.kind).toBe('toggle-eraser');

    // 3. 'contact-erase': hovering with button arms silently without erasing; only contact (pressure>0) erases
    s = createInitialSPenHoverState();
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 100, clientY: 100 },
      'contact-erase',
      2000,
    );
    expect(step.action.kind).toBe('none');
    expect(step.nextState.active).toBe(true);
    expect(step.nextState.erasing).toBe(false);
    expect(step.nextState.armedUntil).toBeGreaterThan(2000);
    s = step.nextState;

    // Still hovering and sweeping in mid-air -> stays silent ('none'), never erases
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 140, clientY: 100 },
      'contact-erase',
      2060,
    );
    expect(step.action.kind).toBe('none');
    expect(step.nextState.erasing).toBe(false);
    s = step.nextState;

    // Now contact screen (pressure > 0) while armed -> starts and moves erase
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0.4, clientX: 145, clientY: 100 },
      'contact-erase',
      2100,
    );
    expect(step.action.kind).toBe('erase-start');
    s = step.nextState;

    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0.4, clientX: 165, clientY: 100 },
      'contact-erase',
      2140,
    );
    expect(step.action.kind).toBe('erase-move');
    s = step.nextState;

    // Lift off screen back into hover while button still held -> commits erase-end while keeping armed
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 165, clientY: 100 },
      'contact-erase',
      2180,
    );
    expect(step.action).toEqual({ kind: 'erase-end', commit: true });
    expect(step.nextState.active).toBe(true);
    expect(step.nextState.erasing).toBe(false);

    // Release button -> bridges short stationary transitions (<250ms, <18px), clears once moved >=18px or elapsed >=250ms
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 165, clientY: 100 },
      'contact-erase',
      2220,
    );
    expect(step.action.kind).toBe('none');
    expect(step.nextState.active).toBe(false);
    expect(step.nextState.releasedAt).toBe(2220);
    expect(isSPenContactArmed(step.nextState, 2340)).toBe(true);
    expect(isSPenContactArmed(step.nextState, 2600)).toBe(false);

    // Moving >= 18px while released clears early
    const movedDisarm = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 190, clientY: 100 },
      'contact-erase',
      2260,
    );
    expect(movedDisarm.nextState.armedUntil).toBe(0);

    // Or waiting >= 250ms stationary while released clears early
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 165, clientY: 100 },
      'contact-erase',
      2480,
    );
    expect(step.nextState.armedUntil).toBe(0);

    // Cooldown also applies right after pen-up
    step = stepSPenHoverMove(
      { ...createInitialSPenHoverState(), lastPenUpTs: 2500 },
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 50, clientY: 50 },
      'contact-erase',
      2550,
    );
    expect(step.action.kind).toBe('none');

    // 4. 'one-shot': toggles one-shot erase on rising edge cleanly with cooldown guard
    s = createInitialSPenHoverState();
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 80, clientY: 80 },
      'one-shot',
      3000,
    );
    expect(step.action.kind).toBe('toggle-one-shot');
    expect(step.nextState.active).toBe(true);
    expect(step.nextState.erasing).toBe(false);
    s = step.nextState;

    // Holding stays silent
    step = stepSPenHoverMove(
      s,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 90, clientY: 85 },
      'one-shot',
      3050,
    );
    expect(step.action.kind).toBe('none');

    // Releasing and pressing again fires a second toggle-one-shot
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, clientX: 90, clientY: 85 },
      'one-shot',
      3100,
    );
    expect(step.nextState.active).toBe(false);
    step = stepSPenHoverMove(
      step.nextState,
      { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 90, clientY: 85 },
      'one-shot',
      3180,
    );
    expect(step.action.kind).toBe('toggle-one-shot');

    // Cooldown suppresses stray signal immediately after pen stroke
    const oneShotCooled = { ...createInitialSPenHoverState(), lastPenUpTs: 3500 };
    expect(
      stepSPenHoverMove(
        oneShotCooled,
        { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 90, clientY: 85 },
        'one-shot',
        3550,
      ).action.kind,
    ).toBe('none');
    expect(
      stepSPenHoverMove(
        oneShotCooled,
        { pointerType: 'pen', button: -1, buttons: 1, pressure: 0, clientX: 90, clientY: 85 },
        'one-shot',
        3650,
      ).action.kind,
    ).toBe('toggle-one-shot');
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

  it('markSPenHoverLeave preserves leave grace for contact-erase and clears toggle mode immediately', () => {
    const armedHover = {
      ...createInitialSPenHoverState(),
      active: true,
      erasing: false,
      armedUntil: 2500,
    };

    const contactLeave = markSPenHoverLeave(armedHover, 'contact-erase', 1000);
    expect(contactLeave.nextState.active).toBe(false);
    expect(contactLeave.nextState.armedUntil).toBe(1000 + SPEN_HOVER_LEAVE_GRACE_MS);
    expect(contactLeave.nextState.releasedAt).toBe(0);
    expect(isSPenContactArmed(contactLeave.nextState, 1200)).toBe(true);
    expect(isSPenContactArmed(contactLeave.nextState, 1950)).toBe(false);

    const toggleLeave = markSPenHoverLeave(armedHover, 'toggle', 1000);
    expect(toggleLeave.nextState.active).toBe(false);
    expect(toggleLeave.nextState.armedUntil).toBe(0);
    expect(isSPenContactArmed(toggleLeave.nextState, 1050)).toBe(false);

    const oneShotLeave = markSPenHoverLeave(armedHover, 'one-shot', 1000);
    expect(oneShotLeave.nextState.active).toBe(false);
    expect(oneShotLeave.nextState.armedUntil).toBe(0);
    expect(isSPenContactArmed(oneShotLeave.nextState, 1050)).toBe(false);
  });

  it('findHitElementAtPoint returns topmost overlapping element and respects rotation', () => {
    const bottomText: TextElement = {
      id: 'el_bottom',
      kind: 'text',
      x: 0.2,
      y: 0.2,
      w: 0.3,
      h: 0.3,
      rotation: 0,
      mode: 'text',
      text: 'bottom',
      checklist: [],
      fontFamily: 'sans',
      fontSize: 16,
      color: '#1e293b',
      backgroundColor: 'transparent',
      bold: false,
      italic: false,
      align: 'left',
    };
    const topTape: MaskingTapeElement = {
      id: 'el_top_tape',
      kind: 'tape',
      x: 0.25,
      y: 0.25,
      w: 0.3,
      h: 0.1,
      rotation: 0,
      color: '#fde68a',
      pattern: 'solid',
      revealed: false,
    };

    expect(findHitElementAtPoint([bottomText, topTape], 0.3, 0.28)?.id).toBe('el_top_tape');

    const rotatedBox: ImageElement = {
      id: 'el_rot',
      kind: 'image',
      x: 0.4,
      y: 0.45,
      w: 0.2,
      h: 0.1,
      rotation: 90,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    };
    const list: PageElement[] = [rotatedBox];
    // Centered at (0.5, 0.5), 90 deg makes vertical extent [0.4, 0.6] and horizontal [0.45, 0.55]
    expect(findHitElementAtPoint(list, 0.5, 0.42, 1)?.id).toBe('el_rot');
    expect(findHitElementAtPoint(list, 0.42, 0.5, 1)).toBeNull();
  });

  it('computeResizedElementBox strictly clamps image aspect ratio, projects rotation, and enforces minimums', () => {
    // 1. Image clamped at bottom edge preserves 1:1 aspect ratio instead of squashing
    const clamped = computeResizedElementBox({
      kind: 'image',
      origX: 0.5,
      origY: 0.7,
      origW: 0.2,
      origH: 0.2,
      origRot: 0,
      dxPx: 400,
      dyPx: 400,
      cssWidth: 1000,
      cssHeight: 1000,
    });
    expect(clamped.w).toBeCloseTo(0.3, 5);
    expect(clamped.h).toBeCloseTo(0.3, 5);
    expect(0.7 + clamped.h).toBeLessThanOrEqual(1.00001);

    // 2. Rotated 90 deg image: downward drag maps to local +x growth proportionally
    const rotated = computeResizedElementBox({
      kind: 'image',
      origX: 0.1,
      origY: 0.1,
      origW: 0.2,
      origH: 0.1,
      origRot: 90,
      dxPx: 0,
      dyPx: 100,
      cssWidth: 1000,
      cssHeight: 1000,
    });
    expect(rotated.w).toBeCloseTo(0.3, 5);
    expect(rotated.h).toBeCloseTo(0.15, 5);

    // 3. Tape & text minimum bounds
    const minTape = computeResizedElementBox({
      kind: 'tape',
      origX: 0.1,
      origY: 0.1,
      origW: 0.2,
      origH: 0.05,
      dxPx: -500,
      dyPx: -500,
      cssWidth: 1000,
      cssHeight: 1000,
    });
    expect(minTape).toEqual({ w: 0.04, h: 0.018 });

    const minText = computeResizedElementBox({
      kind: 'text',
      origX: 0.1,
      origY: 0.1,
      origW: 0.3,
      origH: 0.1,
      dxPx: -500,
      dyPx: -500,
      cssWidth: 1000,
      cssHeight: 1000,
    });
    expect(minText).toEqual({ w: 0.06, h: 0.03 });
  });

  it('applyPartialEraser localizes subdivision near eraser and cleanly splits at small radii', () => {
    const longStroke: Stroke = {
      id: 'stk_partial_local',
      tool: 'fountain',
      color: '#1e293b',
      size: 2,
      opacity: 1,
      points: [
        { x: 0.05, y: 0.5, p: 0.5, t: 0 },
        { x: 0.4, y: 0.5, p: 0.5, t: 10 },
        { x: 0.6, y: 0.5, p: 0.5, t: 20 },
        { x: 0.95, y: 0.5, p: 0.5, t: 30 },
      ],
      bbox: [0.04, 0.49, 0.96, 0.51],
    };

    const res = applyPartialEraser([longStroke], 0.5, 0.5, 0.002, false);
    expect(res.changed).toBe(true);
    expect(res.strokes.length).toBe(2);
    // Far-away outer segments must not be bloated with subdivision points
    expect(res.strokes[0].points[0].x).toBe(0.05);
    expect(res.strokes[1].points[res.strokes[1].points.length - 1].x).toBe(0.95);
    expect(res.strokes[0].bbox[2]).toBeLessThan(0.51);
    expect(res.strokes[1].bbox[0]).toBeGreaterThan(0.49);
  });
});
