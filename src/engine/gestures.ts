import type { SPenButtonAction } from '../types/schema.ts';

export interface PointerSample {
  x: number;
  y: number;
  pressure: number;
  timeStamp: number;
}

export const SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS = 120;
export const SPEN_HOVER_ERASE_MOVE_PX = 14;
export const SPEN_HOVER_ERASE_HOLD_MS = 380;
export const SPEN_HOVER_CLICK_MAX_MS = 650;
export const SPEN_HOVER_CLICK_MAX_MOVE_PX = 20;
export const SPEN_HOVER_CONTACT_ARM_MS = 600;

export function isSPenSideButtonEraser(
  e: Pick<PointerEvent, 'pointerType' | 'button' | 'buttons'>,
): boolean {
  // W3C eraser end / tail button (button 5 / buttons bit 32)
  if ((e.buttons & 32) !== 0 || e.button === 5) return true;
  // Samsung Galaxy Tab S Pen barrel button reports pen + secondary button (button 2 / buttons bit 2)
  return e.pointerType === 'pen' && (e.button === 2 || (e.buttons & 2) !== 0);
}

/**
 * Android Chrome on Samsung Galaxy Tab maps holding the S Pen barrel button while hovering
 * above the screen to `pointerType === 'pen'`, `buttons > 0` (typically `1`), and `pressure === 0`.
 */
export function isSPenHoverButtonSignal(
  e: Pick<PointerEvent, 'pointerType' | 'buttons' | 'pressure'>,
): boolean {
  return e.pointerType === 'pen' && e.buttons > 0 && e.pressure === 0;
}

export interface SPenHoverState {
  active: boolean;
  startX: number;
  startY: number;
  startTime: number;
  movedPx: number;
  erasing: boolean;
  armedUntil: number;
  lastPenUpTs: number;
}

export function createInitialSPenHoverState(): SPenHoverState {
  return {
    active: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    movedPx: 0,
    erasing: false,
    armedUntil: 0,
    lastPenUpTs: 0,
  };
}

export type SPenHoverStepAction =
  | { kind: 'none' }
  | { kind: 'hover-armed' }
  | { kind: 'erase-start' }
  | { kind: 'erase-move' }
  | { kind: 'erase-end'; commit: boolean }
  | { kind: 'toggle-eraser' }
  | { kind: 'clear-ring' };

export function stepSPenHoverMove(
  state: SPenHoverState,
  e: Pick<PointerEvent, 'pointerType' | 'button' | 'buttons' | 'pressure' | 'clientX' | 'clientY'>,
  mode: SPenButtonAction,
  now: number,
): { nextState: SPenHoverState; action: SPenHoverStepAction } {
  if (mode === 'off' || e.pointerType !== 'pen') {
    if (state.active) {
      const nextState: SPenHoverState = {
        ...state,
        active: false,
        erasing: false,
        armedUntil: 0,
        movedPx: 0,
      };
      return {
        nextState,
        action: state.erasing ? { kind: 'erase-end', commit: true } : { kind: 'clear-ring' },
      };
    }
    return { nextState: state, action: { kind: 'none' } };
  }

  const isHoverBtn =
    isSPenHoverButtonSignal(e) ||
    (e.pointerType === 'pen' && isSPenSideButtonEraser(e) && e.buttons > 0);
  const isContinuedContact =
    state.active &&
    e.buttons > 0 &&
    e.pressure > 0 &&
    (mode === 'auto' || mode === 'hover-erase');

  if (isHoverBtn || isContinuedContact) {
    if (!state.active) {
      if (
        state.lastPenUpTs > 0 &&
        now - state.lastPenUpTs < SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS &&
        !isSPenSideButtonEraser(e)
      ) {
        return { nextState: state, action: { kind: 'none' } };
      }
      const erasing = mode === 'hover-erase';
      const nextState: SPenHoverState = {
        ...state,
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        startTime: now,
        movedPx: 0,
        erasing,
        armedUntil: now + SPEN_HOVER_CONTACT_ARM_MS,
      };
      return {
        nextState,
        action: erasing ? { kind: 'erase-start' } : { kind: 'hover-armed' },
      };
    }

    const movedPx = Math.max(
      state.movedPx,
      Math.hypot(e.clientX - state.startX, e.clientY - state.startY),
    );
    const armedUntil = now + SPEN_HOVER_CONTACT_ARM_MS;

    if (state.erasing) {
      return {
        nextState: { ...state, movedPx, armedUntil },
        action: { kind: 'erase-move' },
      };
    }

    if (
      (mode === 'auto' || mode === 'hover-erase') &&
      (isContinuedContact ||
        movedPx >= SPEN_HOVER_ERASE_MOVE_PX ||
        now - state.startTime >= SPEN_HOVER_ERASE_HOLD_MS)
    ) {
      return {
        nextState: { ...state, movedPx, armedUntil, erasing: true },
        action: { kind: 'erase-start' },
      };
    }

    return {
      nextState: { ...state, movedPx, armedUntil },
      action: { kind: 'hover-armed' },
    };
  }

  if (!state.active) {
    return { nextState: state, action: { kind: 'none' } };
  }

  const nextState: SPenHoverState = {
    ...state,
    active: false,
    erasing: false,
    armedUntil: 0,
    movedPx: 0,
  };

  if (state.erasing) {
    return { nextState, action: { kind: 'erase-end', commit: true } };
  }

  const elapsed = now - state.startTime;
  const withinClick =
    mode === 'hover-toggle'
      ? elapsed <= 900 && state.movedPx < 36
      : elapsed <= SPEN_HOVER_CLICK_MAX_MS && state.movedPx < SPEN_HOVER_CLICK_MAX_MOVE_PX;

  if ((mode === 'auto' || mode === 'hover-toggle') && withinClick) {
    return { nextState, action: { kind: 'toggle-eraser' } };
  }

  return { nextState, action: { kind: 'clear-ring' } };
}

export function shouldAllowPointerForWriting(
  e: PointerEvent,
  palmRejection: boolean,
): boolean {
  if (!palmRejection) return true;
  return e.pointerType === 'pen' || e.pointerType === 'mouse';
}

export function extractCoalescedSamples(e: PointerEvent): PointerSample[] {
  const coalesced =
    typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
  if (coalesced && coalesced.length > 0) {
    return coalesced.map((ce) => ({
      x: ce.clientX,
      y: ce.clientY,
      pressure: ce.pressure,
      timeStamp: ce.timeStamp,
    }));
  }
  return [
    {
      x: e.clientX,
      y: e.clientY,
      pressure: e.pressure,
      timeStamp: e.timeStamp,
    },
  ];
}

export const LONG_PRESS_LINK_MS = 420;
export const LONG_PRESS_MAX_DRIFT_PX = 8;

export function hasExceededLongPressDrift(
  startX: number,
  startY: number,
  currX: number,
  currY: number,
): boolean {
  return Math.hypot(currX - startX, currY - startY) > LONG_PRESS_MAX_DRIFT_PX;
}

export function getTouchDistance(
  t1: { clientX: number; clientY: number },
  t2: { clientX: number; clientY: number },
): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}
