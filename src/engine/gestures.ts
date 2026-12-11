export interface PointerSample {
  x: number;
  y: number;
  pressure: number;
  timeStamp: number;
}

export function isSPenSideButtonEraser(e: PointerEvent): boolean {
  // Galaxy S Pen barrel button reports buttons bit 32 or button 5 while hovering/pressed
  return (e.buttons & 32) !== 0 || e.button === 5;
}

export function shouldAllowPointerForWriting(
  e: PointerEvent,
  palmRejection: boolean,
): boolean {
  if (!palmRejection) return true;
  // In palm-rejection mode, only stylus ('pen') or desktop mouse ('mouse') draw; touch is reserved for pan/zoom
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

export function getTouchDistance(t1: { clientX: number; clientY: number }, t2: { clientX: number; clientY: number }): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}
