import type { CalendarEventItem } from '../types/schema.ts';
import { getTodayDateKey } from './pageOps.ts';

/** 'YYYY-MM' */
export type MonthKey = string;

export interface MonthCell {
  dateKey: string;
  day: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  inMonth: boolean;
}

export const WEEKDAY_LABELS_KO = ['일', '월', '화', '수', '목', '금', '토'];

export function parseDateKey(dateKey: string): Date | null {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = parseDateKey(dateKey) ?? new Date();
  return getTodayDateKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays));
}

export function monthKeyOf(dateKey: string): MonthKey {
  return dateKey.slice(0, 7);
}

export function shiftMonthKey(monthKey: MonthKey, delta: number): MonthKey {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(y || 1970, (m || 1) - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthHeading(monthKey: MonthKey): string {
  const [y, m] = monthKey.split('-').map(Number);
  return `${y}년 ${m}월`;
}

/** Always 6 weeks (42 cells), starting on Sunday, so the grid height never jumps */
export function buildMonthGrid(monthKey: MonthKey): MonthCell[] {
  const [y, m] = monthKey.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(y, m - 1, 1 - first.getDay());
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({
      dateKey: getTodayDateKey(dt),
      day: dt.getDate(),
      weekday: dt.getDay(),
      inMonth: dt.getMonth() === m - 1,
    });
  }
  return cells;
}

/** Visible range of a month grid: [startKey, endKeyExclusive) */
export function getMonthGridRange(monthKey: MonthKey): {
  startKey: string;
  endKeyExclusive: string;
} {
  const cells = buildMonthGrid(monthKey);
  return {
    startKey: cells[0].dateKey,
    endKeyExclusive: shiftDateKey(cells[cells.length - 1].dateKey, 1),
  };
}

/** Local calendar date an event starts / ends on (end is exclusive) */
function eventDateSpan(ev: CalendarEventItem): { first: string; lastExclusive: string } {
  if (ev.allDay) {
    const first = ev.start.slice(0, 10);
    const end = ev.end.slice(0, 10);
    return { first, lastExclusive: end > first ? end : shiftDateKey(first, 1) };
  }
  const s = new Date(ev.start);
  const e = new Date(ev.end);
  if (Number.isNaN(s.getTime())) {
    const first = ev.start.slice(0, 10);
    return { first, lastExclusive: shiftDateKey(first, 1) };
  }
  const first = getTodayDateKey(s);
  if (Number.isNaN(e.getTime()) || e.getTime() <= s.getTime()) {
    return { first, lastExclusive: shiftDateKey(first, 1) };
  }
  // An event ending exactly at midnight does not occupy the next day
  const endsAtMidnight =
    e.getHours() === 0 && e.getMinutes() === 0 && e.getSeconds() === 0 && e.getMilliseconds() === 0;
  const lastDay = getTodayDateKey(endsAtMidnight ? new Date(e.getTime() - 1) : e);
  return { first, lastExclusive: shiftDateKey(lastDay, 1) };
}

/**
 * Groups events by every local date they cover inside [startKey, endKeyExclusive).
 * Multi-day events appear on each of their days.
 */
export function groupEventsByDate(
  events: CalendarEventItem[],
  startKey: string,
  endKeyExclusive: string,
): Record<string, CalendarEventItem[]> {
  const out: Record<string, CalendarEventItem[]> = {};
  for (const ev of events) {
    const span = eventDateSpan(ev);
    let key = span.first < startKey ? startKey : span.first;
    let guard = 0;
    while (key < span.lastExclusive && key < endKeyExclusive && guard < 400) {
      (out[key] ??= []).push(ev);
      key = shiftDateKey(key, 1);
      guard += 1;
    }
  }
  return out;
}
