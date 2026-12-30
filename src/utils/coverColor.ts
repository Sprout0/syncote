import { COVER_PALETTE } from '../db/defaults.ts';
import type { NotebookMeta } from '../types/schema.ts';

/** The cover colour used least so far, so that notebooks can be told apart on the shelf */
export function nextCoverColor(notebooks: NotebookMeta[]): string {
  const used = (color: string) => notebooks.filter((n) => !n.trashedAt && n.coverColor === color).length;
  const counts = COVER_PALETTE.map(used);
  return COVER_PALETTE[counts.indexOf(Math.min(...counts))];
}
