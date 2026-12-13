import type { PageElement } from '../types/schema.ts';

/**
 * Element z-order model
 *
 * A page is painted as one unified stack (back → front):
 *   [page background] → [elements with belowInk] → [handwriting ink] → [other elements]
 *
 * Inside each group the array order of `PageData.elements` is the z-order
 * (later index = closer to the front). All helpers here keep the array
 * normalized as "below-ink elements first, then above-ink elements".
 */

export type ElementOrderAction = 'forward' | 'backward' | 'front' | 'back';

export const MIN_ELEMENT_OPACITY = 0.1;

export function isBelowInk(el: PageElement): boolean {
  return el.belowInk === true;
}

export function getElementOpacity(el: PageElement): number {
  const raw = el.opacity;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1;
  return clampElementOpacity(raw);
}

export function clampElementOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(MIN_ELEMENT_OPACITY, Math.min(1, Math.round(value * 100) / 100));
}

/** Stable split preserving relative order inside each layer. */
export function splitElementsByLayer(elements: PageElement[]): {
  below: PageElement[];
  above: PageElement[];
} {
  const below: PageElement[] = [];
  const above: PageElement[] = [];
  for (const el of elements) {
    (isBelowInk(el) ? below : above).push(el);
  }
  return { below, above };
}

/** Elements ordered back → front across both layers. */
export function normalizeElementOrder(elements: PageElement[]): PageElement[] {
  const { below, above } = splitElementsByLayer(elements);
  return [...below, ...above];
}

type StackToken = { ink: true } | { ink: false; el: PageElement };

function withLayerFlag(el: PageElement, belowInk: boolean): PageElement {
  if (belowInk) {
    return el.belowInk === true ? el : ({ ...el, belowInk: true } as PageElement);
  }
  if (el.belowInk === undefined) return el;
  const next = { ...el } as PageElement;
  delete next.belowInk;
  return next;
}

function rebuildFromStack(stack: StackToken[]): PageElement[] {
  const out: PageElement[] = [];
  let passedInk = false;
  for (const token of stack) {
    if (token.ink) {
      passedInk = true;
      continue;
    }
    out.push(withLayerFlag(token.el, !passedInk));
  }
  return out;
}

/**
 * Move one element inside the unified stack.
 * - forward / backward: one step (crossing the handwriting layer counts as one step)
 * - front: topmost, above handwriting
 * - back: bottom-most, below handwriting (pen can write on top of it)
 * Returns the same array instance when nothing changes.
 */
export function moveElementInStack(
  elements: PageElement[],
  elementId: string,
  action: ElementOrderAction,
): PageElement[] {
  const { below, above } = splitElementsByLayer(elements);
  const stack: StackToken[] = [
    ...below.map((el) => ({ ink: false as const, el })),
    { ink: true },
    ...above.map((el) => ({ ink: false as const, el })),
  ];
  const from = stack.findIndex((t) => !t.ink && t.el.id === elementId);
  if (from < 0) return elements;

  let to = from;
  if (action === 'forward') to = Math.min(stack.length - 1, from + 1);
  else if (action === 'backward') to = Math.max(0, from - 1);
  else if (action === 'front') to = stack.length - 1;
  else to = 0;

  if (to === from) {
    const normalized = rebuildFromStack(stack);
    return sameOrder(elements, normalized) ? elements : normalized;
  }

  const [token] = stack.splice(from, 1);
  stack.splice(to, 0, token);
  return rebuildFromStack(stack);
}

/**
 * Put an element directly below (belowInk = true) or directly above the handwriting layer.
 * Below: becomes the front-most of the below-ink group (just under the ink).
 * Above: becomes the back-most of the above-ink group (just over the ink).
 */
export function setElementBelowInk(
  elements: PageElement[],
  elementId: string,
  belowInk: boolean,
): PageElement[] {
  const target = elements.find((el) => el.id === elementId);
  if (!target) return elements;
  const { below, above } = splitElementsByLayer(elements.filter((el) => el.id !== elementId));
  const moved = withLayerFlag(target, belowInk);
  // Just under the ink = end of the below group; just over the ink = start of the above group.
  return [...below, moved, ...above];
}

/** Whether the element can still move one step in the given direction. */
export function canMoveElement(
  elements: PageElement[],
  elementId: string,
  direction: 'forward' | 'backward',
): boolean {
  const ordered = normalizeElementOrder(elements);
  const idx = ordered.findIndex((el) => el.id === elementId);
  if (idx < 0) return false;
  // Stack length is elements + 1 (handwriting layer); index in stack:
  const belowCount = ordered.filter(isBelowInk).length;
  const stackIdx = idx < belowCount ? idx : idx + 1;
  const stackLen = ordered.length + 1;
  return direction === 'forward' ? stackIdx < stackLen - 1 : stackIdx > 0;
}

function sameOrder(a: PageElement[], b: PageElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Group operations (lasso multi-selection). Selected elements keep their relative order.
// ---------------------------------------------------------------------------

function partitionSelected(elements: PageElement[], ids: ReadonlySet<string>) {
  const ordered = normalizeElementOrder(elements);
  const picked = ordered.filter((el) => ids.has(el.id));
  const rest = ordered.filter((el) => !ids.has(el.id));
  return { picked, ...splitElementsByLayer(rest) };
}

/** Put the selected elements right under (true) / right over (false) the handwriting. */
export function setElementsBelowInk(
  elements: PageElement[],
  ids: ReadonlySet<string>,
  belowInk: boolean,
): PageElement[] {
  const { picked, below, above } = partitionSelected(elements, ids);
  if (picked.length === 0) return elements;
  const moved = picked.map((el) => withLayerFlag(el, belowInk));
  return [...below, ...moved, ...above];
}

/** Move the selected elements to the very front (above ink) or very back (below ink). */
export function moveElementsToEdge(
  elements: PageElement[],
  ids: ReadonlySet<string>,
  edge: 'front' | 'back',
): PageElement[] {
  const { picked, below, above } = partitionSelected(elements, ids);
  if (picked.length === 0) return elements;
  if (edge === 'front') {
    return [...below, ...above, ...picked.map((el) => withLayerFlag(el, false))];
  }
  return [...picked.map((el) => withLayerFlag(el, true)), ...below, ...above];
}

export function setElementsOpacity(
  elements: PageElement[],
  ids: ReadonlySet<string>,
  opacity: number,
): PageElement[] {
  const value = clampElementOpacity(opacity);
  let changed = false;
  const next = elements.map((el) => {
    if (!ids.has(el.id)) return el;
    if (value >= 1) {
      if (el.opacity === undefined) return el;
      changed = true;
      const copy = { ...el } as PageElement;
      delete copy.opacity;
      return copy;
    }
    if (el.opacity === value) return el;
    changed = true;
    return { ...el, opacity: value } as PageElement;
  });
  return changed ? next : elements;
}
