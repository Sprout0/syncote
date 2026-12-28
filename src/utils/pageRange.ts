import { safeFileName } from './saveFile.ts';

/** "1-3, 8" → [1, 2, 3, 8] (1-based, sorted). Null when it is not a valid choice of pages. */
export function parsePageRange(text: string, total: number): number[] | null {
  const chosen = new Set<number>();
  const parts = text
    .replace(/\s*[-~–]\s*/g, '-')
    .split(/[\s,]+/)
    .filter(Boolean);
  for (const part of parts) {
    const match = /^(\d+)(?:(-)(\d*))?$/.exec(part);
    if (!match) return null;
    const from = Number(match[1]);
    const to = match[2] ? (match[3] ? Number(match[3]) : total) : from;
    if (from < 1 || from > total || to < from) return null;
    for (let n = from; n <= Math.min(to, total); n += 1) chosen.add(n);
  }
  return chosen.size > 0 ? [...chosen].sort((a, b) => a - b) : null;
}

/** [1, 2, 3, 8] → "1-3, 8" */
export function formatPageRange(pages: number[]): string {
  const groups: [number, number][] = [];
  for (const n of pages) {
    const last = groups.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else groups.push([n, n]);
  }
  return groups.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
}

/** The PDF behind these pages (1-based) is not on this device. Its message can be shown to the user */
export class MissingPdfPagesError extends Error {
  constructor(pages: number[]) {
    super(`${formatPageRange(pages)}쪽의 PDF를 아직 내려받지 못했습니다. 동기화한 뒤 다시 시도하거나, 그 쪽을 빼고 내보내 주세요.`);
  }
}

export function exportFileName(title: string, pages: number[], total: number, ext: string): string {
  const range = pages.length === total && total > 1 ? '' : ` (${formatPageRange(pages)}쪽)`;
  // Many scattered pages would make the name too long for some systems
  return `${safeFileName(title)}${range.length > 40 ? ` (${pages.length}쪽 선택)` : range}.${ext}`;
}
