import type {
  MoodLevel,
  NotebookMeta,
  NotebookTracker,
  TrackerElement,
  TrackerEntry,
  TrackerHabit,
} from '../types/schema.ts';

/** Habit & mood tracker: pure data helpers (no React / storage) */

export const MOOD_LEVELS: MoodLevel[] = [5, 4, 3, 2, 1];
export const MOOD_EMOJI: Record<MoodLevel, string> = {
  5: '😄',
  4: '🙂',
  3: '😐',
  2: '😕',
  1: '😢',
};
export const MOOD_LABELS: Record<MoodLevel, string> = {
  5: '아주 좋음',
  4: '좋음',
  3: '보통',
  2: '별로',
  1: '나쁨',
};
/** index 0 = level 1 … index 4 = level 5 */
export const DEFAULT_MOOD_COLORS = ['#ef4444', '#fb923c', '#facc15', '#84cc16', '#22c55e'];
export const HABIT_COLORS = [
  '#2563eb',
  '#16a34a',
  '#db2777',
  '#ea580c',
  '#7c3aed',
  '#0891b2',
  '#ca8a04',
  '#475569',
];
export const MAX_HABITS = 12;

export const EMPTY_TRACKER: NotebookTracker = { habits: [], entries: {} };

export function habitKey(dateKey: string, habitId: string): string {
  return `${dateKey}|h:${habitId}`;
}

export function moodKey(dateKey: string): string {
  return `${dateKey}|mood`;
}

export function getTracker(nb: Pick<NotebookMeta, 'tracker'> | undefined): NotebookTracker {
  const t = nb?.tracker;
  if (!t || !Array.isArray(t.habits) || typeof t.entries !== 'object' || !t.entries) {
    return EMPTY_TRACKER;
  }
  return t;
}

export function activeHabits(tracker: NotebookTracker): TrackerHabit[] {
  return tracker.habits
    .filter((h) => !h.archived)
    .slice()
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function isHabitDone(tracker: NotebookTracker, dateKey: string, habitId: string): boolean {
  return tracker.entries[habitKey(dateKey, habitId)]?.v === 1;
}

export function getMood(tracker: NotebookTracker, dateKey: string): MoodLevel | null {
  const v = tracker.entries[moodKey(dateKey)]?.v;
  return v && v >= 1 && v <= 5 ? (v as MoodLevel) : null;
}

export function moodColor(tracker: NotebookTracker, level: MoodLevel): string {
  return tracker.moodColors?.colors[level - 1] ?? DEFAULT_MOOD_COLORS[level - 1];
}

export function withEntry(
  tracker: NotebookTracker,
  key: string,
  v: number,
  now = Date.now(),
): NotebookTracker {
  return { ...tracker, entries: { ...tracker.entries, [key]: { v, t: now } } };
}

export function withHabits(tracker: NotebookTracker, habits: TrackerHabit[]): NotebookTracker {
  return { ...tracker, habits };
}

/** Per-cell merge: every habit and every day keeps whichever device changed it last */
export function mergeTracker(
  a: NotebookTracker | undefined,
  b: NotebookTracker | undefined,
): NotebookTracker | undefined {
  if (!a) return b;
  if (!b) return a;
  const habits = new Map<string, TrackerHabit>();
  for (const h of [...a.habits, ...b.habits]) {
    const prev = habits.get(h.id);
    if (!prev || h.updatedAt > prev.updatedAt) habits.set(h.id, h);
  }
  const entries: Record<string, TrackerEntry> = { ...a.entries };
  for (const [k, e] of Object.entries(b.entries)) {
    const prev = entries[k];
    if (!prev || e.t > prev.t) entries[k] = e;
  }
  const moodColors =
    a.moodColors && b.moodColors
      ? a.moodColors.t >= b.moodColors.t
        ? a.moodColors
        : b.moodColors
      : (a.moodColors ?? b.moodColors);
  return {
    habits: Array.from(habits.values()),
    entries,
    ...(moodColors ? { moodColors } : {}),
  };
}

// ---------------------------------------------------------------------------
// Dates

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

/** Earliest diary date mapped to this page */
export function mappedDateForPage(
  nb: Pick<NotebookMeta, 'dateMap'>,
  pageId: string,
): string | null {
  let best: string | null = null;
  for (const [date, pid] of Object.entries(nb.dateMap)) {
    if (pid === pageId && (!best || date < best)) best = date;
  }
  return best;
}

export function resolveTrackerDate(
  el: Pick<TrackerElement, 'dateKey'>,
  nb: Pick<NotebookMeta, 'dateMap'>,
  pageId: string,
): string | null {
  return el.dateKey ?? mappedDateForPage(nb, pageId);
}

export function resolveTrackerMonth(
  el: Pick<TrackerElement, 'month'>,
  nb: Pick<NotebookMeta, 'dateMap'>,
  pageId: string,
  today: Date = new Date(),
): string {
  return el.month ?? mappedDateForPage(nb, pageId)?.slice(0, 7) ?? toDateKey(today).slice(0, 7);
}

/** Monday → Sunday of the week containing `dateKey` */
export function daysOfWeek(dateKey: string): string[] {
  const d = new Date(`${dateKey}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(d);
    day.setDate(d.getDate() + i);
    return toDateKey(day);
  });
}

export function resolveTrackerWeek(
  el: Pick<TrackerElement, 'dateKey'>,
  nb: Pick<NotebookMeta, 'dateMap'>,
  pageId: string,
  today: Date = new Date(),
): string[] {
  return daysOfWeek(resolveTrackerDate(el, nb, pageId) ?? toDateKey(today));
}

export function daysOfMonth(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m) return [];
  const count = new Date(y, m, 0).getDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/** Consecutive done days ending at `dateKey` (or the day before, if today isn't done yet) */
export function habitStreak(tracker: NotebookTracker, habitId: string, dateKey: string): number {
  const d = new Date(`${dateKey}T12:00:00`);
  if (!isHabitDone(tracker, dateKey, habitId)) d.setDate(d.getDate() - 1);
  let n = 0;
  while (n < 3660 && isHabitDone(tracker, toDateKey(d), habitId)) {
    n += 1;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

export function monthCompletion(
  tracker: NotebookTracker,
  habitId: string,
  month: string,
): { done: number; days: number } {
  const days = daysOfMonth(month);
  return { done: days.filter((d) => isHabitDone(tracker, d, habitId)).length, days: days.length };
}

/** Mood per day of a month (for calendar dots) */
export function moodsByDate(tracker: NotebookTracker): Record<string, MoodLevel> {
  const out: Record<string, MoodLevel> = {};
  for (const [k, e] of Object.entries(tracker.entries)) {
    if (!k.endsWith('|mood') || e.v < 1 || e.v > 5) continue;
    out[k.slice(0, 10)] = e.v as MoodLevel;
  }
  return out;
}

export function sanitizeTracker(raw: unknown): NotebookTracker | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<NotebookTracker>;
  const habits = Array.isArray(r.habits)
    ? r.habits.filter(
        (h): h is TrackerHabit =>
          Boolean(h) && typeof h.id === 'string' && typeof h.name === 'string',
      )
    : [];
  const entries: Record<string, TrackerEntry> = {};
  if (r.entries && typeof r.entries === 'object') {
    for (const [k, e] of Object.entries(r.entries)) {
      if (e && typeof e.v === 'number' && typeof e.t === 'number') entries[k] = e;
    }
  }
  return { habits, entries, ...(r.moodColors ? { moodColors: r.moodColors } : {}) };
}

export const TRACKER_WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export function formatTrackerDate(dateKey: string): string {
  const d = new Date(`${dateKey}T12:00:00`);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${TRACKER_WEEKDAYS[d.getDay()]})`;
}

export function formatTrackerMonth(month: string): string {
  const [y, m] = month.split('-');
  return `${y}년 ${Number(m)}월`;
}


/** Calendar marks: the first notebook in the list that has a mood for a day wins */
export function calendarMoods(
  notebooks: readonly Pick<NotebookMeta, 'tracker'>[],
): Record<string, { emoji: string; color: string; label: string }> {
  const out: Record<string, { emoji: string; color: string; label: string }> = {};
  for (const nb of notebooks) {
    const tracker = getTracker(nb);
    for (const [date, level] of Object.entries(moodsByDate(tracker))) {
      if (out[date]) continue;
      out[date] = { emoji: MOOD_EMOJI[level], color: moodColor(tracker, level), label: MOOD_LABELS[level] };
    }
  }
  return out;
}

/** Today block text size that fits its width (5 moods) and its rows (header, moods, habits) */
export function todayBlockFontSize(width: number, height: number, habitCount: number): number {
  return Math.min(width / 15, height / (5.5 + 1.7 * Math.max(1, habitCount)));
}

/** Weekly block text size that fits its width (7 days) and its rows (mood + habits) */
export function weekBlockFontSize(width: number, height: number, habitCount: number): number {
  const rows = 1 + Math.max(1, habitCount);
  return Math.min(width / 17, height / (4 + 1.85 * rows));
}

/** "12월 14일 – 20일" (or "12월 28일 – 1월 3일" across months) */
export function formatTrackerWeek(days: string[]): string {
  const [a, b] = [days[0], days[days.length - 1]];
  const ma = Number(a.slice(5, 7));
  const mb = Number(b.slice(5, 7));
  return `${ma}월 ${Number(a.slice(8))}일 – ${mb === ma ? '' : `${mb}월 `}${Number(b.slice(8))}일`;
}

/** 월 … 일 */
export const TRACKER_WEEKDAYS_MON_FIRST = ['월', '화', '수', '목', '금', '토', '일'];
