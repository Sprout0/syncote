export interface PointerSample {
  x: number;
  y: number;
  pressure: number;
  timeStamp: number;
}

export function isSPenSideButtonEraser(
  e: Pick<PointerEvent, 'pointerType' | 'button' | 'buttons'>,
): boolean {
  // W3C eraser end / tail button (button 5 / buttons bit 32)
  if ((e.buttons & 32) !== 0 || e.button === 5) return true;
  // Samsung Galaxy Tab S Pen barrel button reports pen + secondary button (button 2 / buttons bit 2)
  return e.pointerType === 'pen' && (e.button === 2 || (e.buttons & 2) !== 0);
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
