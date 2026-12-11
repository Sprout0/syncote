import type { SPenButtonAction } from '../types/schema.ts';

export interface PointerSample {
  x: number;
  y: number;
  pressure: number;
  timeStamp: number;
}

export const SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS = 120;
export const SPEN_HOVER_CONTACT_ARM_MS = 1200;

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
  | { kind: 'erase-start' }
  | { kind: 'erase-move' }
  | { kind: 'erase-end'; commit: boolean }
  | { kind: 'toggle-eraser' };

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
        action: state.erasing ? { kind: 'erase-end', commit: true } : { kind: 'none' },
      };
    }
    return { nextState: state, action: { kind: 'none' } };
  }

  const isHoverBtn =
    isSPenHoverButtonSignal(e) ||
    (e.pointerType === 'pen' && isSPenSideButtonEraser(e) && e.buttons > 0);

  if (mode === 'toggle') {
    if (isHoverBtn) {
      if (!state.active) {
        if (
          state.lastPenUpTs > 0 &&
          now - state.lastPenUpTs < SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS &&
          !isSPenSideButtonEraser(e)
        ) {
          return { nextState: state, action: { kind: 'none' } };
        }
        return {
          nextState: {
            ...state,
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            startTime: now,
            movedPx: 0,
            erasing: false,
            armedUntil: 0,
          },
          action: { kind: 'toggle-eraser' },
        };
      }
      return { nextState: state, action: { kind: 'none' } };
    }

    if (state.active) {
      return {
        nextState: {
          ...state,
          active: false,
          erasing: false,
          armedUntil: 0,
          movedPx: 0,
        },
        action: { kind: 'none' },
      };
    }
    return { nextState: state, action: { kind: 'none' } };
  }

  // Mode: 'contact-erase' — hovering arms silently, only screen contact (pressure > 0) erases
  if (state.active && e.buttons > 0 && e.pressure > 0) {
    const armedUntil = now + SPEN_HOVER_CONTACT_ARM_MS;
    if (!state.erasing) {
      return {
        nextState: { ...state, erasing: true, armedUntil },
        action: { kind: 'erase-start' },
      };
    }
    return {
      nextState: { ...state, armedUntil },
      action: { kind: 'erase-move' },
    };
  }

  if (isHoverBtn && e.pressure === 0) {
    const armedUntil = now + SPEN_HOVER_CONTACT_ARM_MS;
    if (state.erasing) {
      return {
        nextState: { ...state, active: true, erasing: false, armedUntil },
        action: { kind: 'erase-end', commit: true },
      };
    }
    if (!state.active) {
      if (
        state.lastPenUpTs > 0 &&
        now - state.lastPenUpTs < SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS &&
        !isSPenSideButtonEraser(e)
      ) {
        return { nextState: state, action: { kind: 'none' } };
      }
      return {
        nextState: {
          ...state,
          active: true,
          startX: e.clientX,
          startY: e.clientY,
          startTime: now,
          movedPx: 0,
          erasing: false,
          armedUntil,
        },
        action: { kind: 'none' },
      };
    }
    return {
      nextState: { ...state, armedUntil },
      action: { kind: 'none' },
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
  return {
    nextState,
    action: state.erasing ? { kind: 'erase-end', commit: true } : { kind: 'none' },
  };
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
