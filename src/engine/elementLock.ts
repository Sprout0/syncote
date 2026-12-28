import type { PageElement } from '../types/schema.ts';

/** Link areas and tracker blocks exist to be tapped, so only these can be locked in place */
export const canLock = (el: PageElement): boolean =>
  el.kind === 'image' || el.kind === 'sticker' || el.kind === 'text' || el.kind === 'tape';

/** Locked objects cannot be moved, resized, deleted or lassoed, and the pen writes over them */
export const isLocked = (el: PageElement): boolean => canLock(el) && el.locked === true;

/** Same element with the lock set or removed (the field is absent when unlocked) */
export function withLock<T extends PageElement>(el: T, locked: boolean): T {
  if (!canLock(el) || isLocked(el) === locked) return el;
  const next = { ...el };
  if (locked) next.locked = true;
  else delete next.locked;
  return next;
}
