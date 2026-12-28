import type { DiaryTemplate, PageRef, TrackerElement } from '../types/schema.ts';

/**
 * Page layout of the default diary, shared by the PDF generator and the app.
 *
 * The habit & mood blocks that come with the diary are not saved per page when the diary is
 * made: the notebook only records which diary it is (`diaryTemplate`), and the blocks are worked
 * out here whenever pages are loaded. A page is only stored (and synced) once the user changes
 * it. This keeps a new 398-page diary from uploading hundreds of page files on first sync.
 *
 * Coordinates are top-left based, in PDF points.
 */

export const DIARY_YEAR = 2027;
export type DiaryOrientation = 'landscape' | 'portrait';
/** weekly: 53 weekly spreads · daily: one page per day */
export type DiaryLayout = 'weekly' | 'daily';

export const DAY_MS = 86_400_000;
export const MEMO_PAGES = 6;
/** Height of every inner page header (title row + rule) */
export const HEADER_H = 60;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A habit / mood tracker block on a diary page (normalized box) */
export interface SampleDiaryTrackerBlock {
  pageNumber: number;
  trackerType: 'today' | 'habit-week' | 'habit-month' | 'mood-month';
  /** YYYY-MM for month blocks */
  month?: string;
  /** The day for 'today', any day of the week for 'habit-week' */
  dateKey?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function formatUtcDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** Monday of every week that touches the year (2027: 53 weeks from 2026-12-28) */
export function buildWeeks(year: number): number[] {
  const jan1Ms = Date.UTC(year, 0, 1);
  const mondayOffset = (new Date(jan1Ms).getUTCDay() + 6) % 7;
  const weeks: number[] = [];
  for (let ms = jan1Ms - mondayOffset * DAY_MS; new Date(ms).getUTCFullYear() <= year; ms += 7 * DAY_MS) {
    weeks.push(ms);
  }
  return weeks;
}

export function buildDays(year: number): string[] {
  const days: string[] = [];
  for (let ms = Date.UTC(year, 0, 1); new Date(ms).getUTCFullYear() === year; ms += DAY_MS) {
    days.push(formatUtcDateKey(ms));
  }
  return days;
}

// ---------------------------------------------------------------------------
// Frame

export interface DiaryFrame {
  W: number;
  H: number;
  portrait: boolean;
  /** Page margin around the tab bar + sheet */
  M: number;
  TAB_H: number;
  SHEET_TOP: number;
  content: { x: number; y: number; w: number; bottom: number };
  /** Where page content starts below the header */
  bodyTop: number;
}

export function diaryFrame(orientation: DiaryOrientation): DiaryFrame {
  const portrait = orientation === 'portrait';
  // 4:3 either way
  const W = portrait ? 768 : 1024;
  const H = portrait ? 1024 : 768;
  const M = 14;
  const TAB_H = 32;
  const SHEET_TOP = M + TAB_H;
  const content = { x: M + 20, y: SHEET_TOP + 18, w: W - 2 * (M + 20), bottom: H - M - 18 };
  return { W, H, portrait, M, TAB_H, SHEET_TOP, content, bodyTop: content.y + HEADER_H };
}

/** Monthly habit & mood page: mood calendar + goals / review on top, habit table below */
export function trackerPageRects(f: DiaryFrame) {
  const gap = 14;
  const { x, w, bottom } = f.content;
  const habitH = Math.round((bottom - f.bodyTop) * (f.portrait ? 0.3 : 0.38));
  const topH = bottom - f.bodyTop - habitH - gap;
  const moodW = Math.round(w * (f.portrait ? 0.56 : 0.47));
  const sideX = x + moodW + gap;
  const sideW = w - moodW - gap;
  const boxH = (topH - gap) / 2;
  return {
    mood: { x, y: f.bodyTop, w: moodW, h: topH },
    goals: { x: sideX, y: f.bodyTop, w: sideW, h: boxH },
    review: { x: sideX, y: f.bodyTop + boxH + gap, w: sideW, h: boxH },
    habit: { x, y: bottom - habitH, w, h: habitH },
  };
}

/** Weekly spread: checklist card + 7 day cards; the week's habit block sits in the checklist card */
export function weeklyRects(f: DiaryFrame) {
  const cols = f.portrait ? 2 : 4;
  const rows = 8 / cols;
  const gapX = 14;
  const gapY = 14;
  const cardW = (f.content.w - (cols - 1) * gapX) / cols;
  const cardH = (f.content.bottom - f.bodyTop - (rows - 1) * gapY) / rows;
  const slot = (i: number) => ({
    x: f.content.x + (i % cols) * (cardW + gapX),
    y: f.bodyTop + Math.floor(i / cols) * (cardH + gapY),
  });
  // Stacked in a tall card, side by side in a wide one
  const { x, y } = slot(0);
  const wide = cardW > cardH * 1.3;
  const listW = wide ? Math.round(cardW * 0.44) : cardW;
  const blockH = wide ? cardH - 8 : Math.round(cardH * 0.52);
  const listBottom = wide ? y + cardH - 8 : y + cardH - blockH - 6;
  const weekBlock: Rect = wide
    ? { x: x + listW, y: y + 4, w: cardW - listW - 4, h: blockH }
    : { x: x + 4, y: y + cardH - blockH - 4, w: cardW - 8, h: blockH };
  return { cardW, cardH, slot, listW, listBottom, weekBlock };
}

/** Day page: today's mood & habits, to-do, notes */
export function dailyRects(f: DiaryFrame) {
  const gap = 14;
  const { x, w, bottom } = f.content;
  const bodyH = bottom - f.bodyTop;
  if (f.portrait) {
    const topH = Math.round(bodyH * 0.34);
    const half = (w - gap) / 2;
    return {
      today: { x, y: f.bodyTop, w: half, h: topH },
      todo: { x: x + half + gap, y: f.bodyTop, w: half, h: topH },
      notes: { x, y: f.bodyTop + topH + gap, w, h: bodyH - topH - gap },
    };
  }
  const leftW = Math.round(w * 0.36);
  const todayH = Math.round(bodyH * 0.46);
  return {
    today: { x, y: f.bodyTop, w: leftW, h: todayH },
    todo: { x, y: f.bodyTop + todayH + gap, w: leftW, h: bodyH - todayH - gap },
    notes: { x: x + leftW + gap, y: f.bodyTop, w: w - leftW - gap, h: bodyH },
  };
}

// ---------------------------------------------------------------------------
// Page numbers (1-based) and blocks

/** cover, key dates, yearly plan, 12 × (calendar, habit & mood), weekly or daily pages, memo */
export function sampleDiaryPageNumbers(layout: DiaryLayout, year = DIARY_YEAR) {
  const body = layout === 'daily' ? buildDays(year).length : buildWeeks(year).length;
  const first = 4 + 24;
  return {
    calendar: (month0: number) => 4 + 2 * month0,
    tracker: (month0: number) => 5 + 2 * month0,
    body: (i: number) => first + i,
    memo: (i: number) => first + body + i,
    count: first + body + MEMO_PAGES - 1,
  };
}

export function sampleDiaryTrackerBlocks(
  orientation: DiaryOrientation,
  layout: DiaryLayout,
  year = DIARY_YEAR,
): SampleDiaryTrackerBlock[] {
  const f = diaryFrame(orientation);
  const n = sampleDiaryPageNumbers(layout, year);
  const out: SampleDiaryTrackerBlock[] = [];
  const add = (pageNumber: number, block: Omit<SampleDiaryTrackerBlock, 'pageNumber' | 'x' | 'y' | 'w' | 'h'>, r: Rect) =>
    out.push({ pageNumber, ...block, x: r.x / f.W, y: r.y / f.H, w: r.w / f.W, h: r.h / f.H });

  const tp = trackerPageRects(f);
  for (let m = 0; m < 12; m += 1) {
    const month = `${year}-${pad2(m + 1)}`;
    add(n.tracker(m), { trackerType: 'mood-month', month }, tp.mood);
    add(n.tracker(m), { trackerType: 'habit-month', month }, tp.habit);
  }
  if (layout === 'daily') {
    const today = dailyRects(f).today;
    buildDays(year).forEach((dateKey, i) => add(n.body(i), { trackerType: 'today', dateKey }, today));
  } else {
    const week = weeklyRects(f).weekBlock;
    buildWeeks(year).forEach((mondayMs, i) =>
      add(n.body(i), { trackerType: 'habit-week', dateKey: formatUtcDateKey(mondayMs) }, week),
    );
  }
  return out;
}

const blocksCache = new Map<string, Map<number, SampleDiaryTrackerBlock[]>>();

function blocksByPage(t: DiaryTemplate): Map<number, SampleDiaryTrackerBlock[]> {
  const key = `${t.year}/${t.orientation}/${t.layout}`;
  let byPage = blocksCache.get(key);
  if (!byPage) {
    byPage = new Map();
    for (const b of sampleDiaryTrackerBlocks(t.orientation, t.layout, t.year)) {
      byPage.set(b.pageNumber, [...(byPage.get(b.pageNumber) ?? []), b]);
    }
    blocksCache.set(key, byPage);
  }
  return byPage;
}

/**
 * The diary's built-in tracker blocks for a page that has never been saved. Ids are the same on
 * every device, so a block edited on two devices merges instead of appearing twice.
 */
export function templateElementsForPage(t: DiaryTemplate, page: PageRef): TrackerElement[] {
  if (t.kind !== 'sample-diary' || page.sourceType !== 'pdf' || !page.pdfPageNumber || page.pdfAssetId) return [];
  return (blocksByPage(t).get(page.pdfPageNumber) ?? []).map((b, i) => ({
    id: `tpl_${page.pageId}_${i}`,
    kind: 'tracker',
    trackerType: b.trackerType,
    ...(b.month ? { month: b.month } : {}),
    ...(b.dateKey ? { dateKey: b.dateKey } : {}),
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    rotation: 0,
    updatedAt: 0,
  }));
}
