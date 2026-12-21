import {
  PDFArray,
  PDFDocument,
  PDFName,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
  type RGB,
} from 'pdf-lib';
import { drawKoreanVectorText } from './koreanHolidayGlyphs.ts';

export const DIARY_YEAR = 2027;

/**
 * Verified 2027 South Korean public & substitute holidays (우주항공청 2027년 월력요항 기준).
 */
export const KOREAN_HOLIDAYS_2027: Record<string, string> = {
  '2027-01-01': '새해 첫날',
  '2027-02-06': '설날 연휴',
  '2027-02-07': '설날',
  '2027-02-08': '설날 연휴',
  '2027-02-09': '대체공휴일',
  '2027-03-01': '삼일절',
  '2027-05-01': '노동절',
  '2027-05-03': '대체공휴일',
  '2027-05-05': '어린이날',
  '2027-05-13': '부처님오신날',
  '2027-06-06': '현충일',
  '2027-07-17': '제헌절',
  '2027-07-19': '대체공휴일',
  '2027-08-15': '광복절',
  '2027-08-16': '대체공휴일',
  '2027-09-14': '추석 연휴',
  '2027-09-15': '추석',
  '2027-09-16': '추석 연휴',
  '2027-10-03': '개천절',
  '2027-10-04': '대체공휴일',
  '2027-10-09': '한글날',
  '2027-10-11': '대체공휴일',
  '2027-12-25': '성탄절',
  '2027-12-27': '대체공휴일',
};

/** A habit / mood tracker block to put on a page when the diary is created (normalized box) */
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

export type DiaryOrientation = 'landscape' | 'portrait';
/** weekly: 53 weekly spreads · daily: one page per day (365) */
export type DiaryLayout = 'weekly' | 'daily';

export interface SampleDiaryOptions {
  /** landscape 1024×768 (tablet sideways) or portrait 768×1024 (phone, tablet upright) */
  orientation?: DiaryOrientation;
  layout?: DiaryLayout;
}

export interface SampleDiaryPdfResult {
  pdfBytes: Uint8Array;
  /** 1-based page number recommended for initial open (matching weekly page if in range, else 1 Cover) */
  dailyPageNumber: number;
  /** YYYY-MM-DD -> 1-based PDF page number */
  dateMapByPdfPage: Record<string, number>;
  /** Total page count */
  pageCount: number;
  /** Tracker blocks laid out on the monthly tracker pages and weekly spreads */
  trackerBlocks: SampleDiaryTrackerBlock[];
  orientation: DiaryOrientation;
  layout: DiaryLayout;
}

const MONTH_FULL = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
];
const MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAY_SUN_FIRST = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const WEEKDAY_MON_FIRST = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

const DAY_MS = 86_400_000;
const MEMO_PAGES = 6;

const pad2 = (n: number) => String(n).padStart(2, '0');
const spaced = (s: string) => s.split('').join(' ');

function formatUtcDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatUtcMonthDay(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getUTCMonth() + 1)}.${pad2(d.getUTCDate())}`;
}

function formatLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function getUtcDaysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function getUtcFirstDayOfMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12 - 1, 1)).getUTCDay();
}

/** Monday of every week that touches the year (2027: 53 weeks from 2026-12-28) */
function buildWeeks(year: number): number[] {
  const jan1Ms = Date.UTC(year, 0, 1);
  const mondayOffset = (new Date(jan1Ms).getUTCDay() + 6) % 7;
  const weeks: number[] = [];
  for (let ms = jan1Ms - mondayOffset * DAY_MS; new Date(ms).getUTCFullYear() <= year; ms += 7 * DAY_MS) {
    weeks.push(ms);
  }
  return weeks;
}

/** The month a week mostly belongs to (its Thursday), clamped to the diary year */
function getPrimaryMonthForWeek(weekMondayMs: number, year: number): number {
  const thursday = new Date(weekMondayMs + 3 * DAY_MS);
  const y = thursday.getUTCFullYear();
  if (y < year) return 1;
  if (y > year) return 12;
  return thursday.getUTCMonth() + 1;
}

function addInternalLinkAnnotation(
  doc: PDFDocument,
  sourcePage: PDFPage,
  targetPage: PDFPage,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const linkAnnot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [x, y, x + w, y + h],
    Border: [0, 0, 0],
    Dest: [targetPage.ref, 'XYZ', null, null, null],
  });
  const linkRef = doc.context.register(linkAnnot);
  const existingAnnots = sourcePage.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (existingAnnots) {
    existingAnnots.push(linkRef);
  } else {
    sourcePage.node.set(PDFName.of('Annots'), doc.context.obj([linkRef]));
  }
}

// ---------------------------------------------------------------------------
// Palette

const C_FRAME = rgb(0.955, 0.956, 0.962);
const C_PAPER = rgb(1, 1, 1);
const C_TAB = rgb(0.918, 0.922, 0.932);
const C_BORDER = rgb(0.84, 0.85, 0.88);
const C_GRID = rgb(0.9, 0.91, 0.93);
const C_SOFT = rgb(0.968, 0.97, 0.977);
const C_DISABLED = rgb(0.945, 0.947, 0.953);
const C_INK = rgb(0.27, 0.28, 0.32);
const C_MUTED = rgb(0.54, 0.56, 0.6);
const C_RED = rgb(0.77, 0.27, 0.27);
const C_BLUE = rgb(0.28, 0.45, 0.72);
const C_SAT_TINT = rgb(0.945, 0.958, 0.985);
const C_SUN_TINT = rgb(0.99, 0.955, 0.955);
const C_HOLIDAY_TINT = rgb(0.996, 0.935, 0.935);

/** Text colour for a date: Sunday / holiday red, Saturday blue */
function dayColor(weekdaySun0: number, holiday: boolean): RGB {
  if (weekdaySun0 === 0 || holiday) return C_RED;
  if (weekdaySun0 === 6) return C_BLUE;
  return C_INK;
}

// ---------------------------------------------------------------------------

export async function generateSampleDiaryPdf(
  referenceDate: Date = new Date(),
  options: SampleDiaryOptions = {},
): Promise<SampleDiaryPdfResult> {
  const orientation = options.orientation ?? 'landscape';
  const portrait = orientation === 'portrait';
  const layout = options.layout ?? 'weekly';
  const daily = layout === 'daily';
  const year = DIARY_YEAR;
  const holidays = KOREAN_HOLIDAYS_2027;
  const doc = await PDFDocument.create();
  doc.setTitle(`Syncote ${year} Digital Diary`);
  doc.setAuthor('Syncote');
  doc.setSubject(`${year} Hyperlinked Diary (Monthly, Weekly, Checklist, Memo)`);

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  // 4:3 either way
  const W = portrait ? 768 : 1024;
  const H = portrait ? 1024 : 768;

  // Frame: tab bar on top, white sheet below. All layout below uses top-left coordinates.
  const M = 14;
  const TAB_H = 32;
  const SHEET_TOP = M + TAB_H;
  const content = {
    x: M + 20,
    y: SHEET_TOP + 18,
    w: W - 2 * (M + 20),
    bottom: H - M - 18,
  };

  // --- drawing helpers (top-left origin) ----------------------------------
  type TextOpts = {
    size: number;
    bold?: boolean;
    color?: RGB;
    align?: 'left' | 'center' | 'right';
    maxWidth?: number;
  };
  const text = (page: PDFPage, s: string, x: number, baseline: number, o: TextOpts): number => {
    const font: PDFFont = o.bold ? fontBold : fontRegular;
    let size = o.size;
    let w = font.widthOfTextAtSize(s, size);
    if (o.maxWidth && w > o.maxWidth) {
      size *= o.maxWidth / w;
      w = o.maxWidth;
    }
    const dx = o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0;
    page.drawText(s, { x: x + dx, y: H - baseline, size, font, color: o.color ?? C_INK });
    return w;
  };
  const textWidth = (s: string, size: number, bold = false) =>
    (bold ? fontBold : fontRegular).widthOfTextAtSize(s, size);
  const korean = (
    page: PDFPage,
    s: string,
    x: number,
    baseline: number,
    o: { size: number; color?: RGB; align?: 'left' | 'right' | 'center'; maxWidth?: number },
  ) =>
    drawKoreanVectorText(page, s, {
      x,
      y: H - baseline,
      size: o.size,
      color: o.color ?? C_RED,
      align: o.align,
      maxWidth: o.maxWidth,
    });
  const rect = (
    page: PDFPage,
    x: number,
    y: number,
    w: number,
    h: number,
    fill?: RGB,
    border?: RGB,
    borderWidth = 0.7,
  ) =>
    page.drawRectangle({
      x,
      y: H - y - h,
      width: w,
      height: h,
      color: fill,
      borderColor: border,
      borderWidth: border ? borderWidth : 0,
    });
  const hline = (page: PDFPage, x1: number, x2: number, y: number, thickness = 0.5, color = C_GRID) =>
    page.drawLine({ start: { x: x1, y: H - y }, end: { x: x2, y: H - y }, thickness, color });
  const vline = (page: PDFPage, x: number, y1: number, y2: number, thickness = 0.5, color = C_GRID) =>
    page.drawLine({ start: { x, y: H - y1 }, end: { x, y: H - y2 }, thickness, color });
  const link = (page: PDFPage, target: PDFPage, x: number, y: number, w: number, h: number) =>
    addInternalLinkAnnotation(doc, page, target, x, H - y - h, w, h);
  const grid = (page: PDFPage, x: number, y: number, w: number, h: number, step: number, thickness = 0.4) => {
    for (let gx = x + step; gx < x + w - 1; gx += step) vline(page, gx, y, y + h, thickness);
    for (let gy = y + step; gy < y + h - 1; gy += step) hline(page, x, x + w, gy, thickness);
  };

  // --- pages (allocated up front so links can point anywhere) ---------------
  const add = () => doc.addPage([W, H]);
  const pCover = add();
  const pIndex = add();
  const pYearly = add();
  const monthlyPages: PDFPage[] = [];
  const trackerPages: PDFPage[] = [];
  for (let m = 0; m < 12; m += 1) {
    monthlyPages.push(add());
    trackerPages.push(add());
  }
  const weekMondays = buildWeeks(year);
  const weeklyPages = daily ? [] : weekMondays.map(() => add());
  const dayKeys: string[] = [];
  for (let ms = Date.UTC(year, 0, 1); new Date(ms).getUTCFullYear() === year; ms += DAY_MS) {
    dayKeys.push(formatUtcDateKey(ms));
  }
  const dailyPages = daily ? dayKeys.map(() => add()) : [];
  const memoPages = Array.from({ length: MEMO_PAGES }, () => add());

  const allPages = doc.getPages();
  const pageNumber = (p: PDFPage) => allPages.indexOf(p) + 1;
  const trackerBlocks: SampleDiaryTrackerBlock[] = [];
  const placeBlock = (
    page: PDFPage,
    block: Omit<SampleDiaryTrackerBlock, 'pageNumber' | 'x' | 'y' | 'w' | 'h'>,
    x: number,
    y: number,
    w: number,
    h: number,
  ) => trackerBlocks.push({ pageNumber: pageNumber(page), ...block, x: x / W, y: y / H, w: w / W, h: h / H });

  const weekIndexByDate: Record<string, number> = {};
  const dateMapByPdfPage: Record<string, number> = {};
  weekMondays.forEach((mondayMs, weekIdx) => {
    for (let d = 0; d < 7; d += 1) {
      const key = formatUtcDateKey(mondayMs + d * DAY_MS);
      weekIndexByDate[key] = weekIdx;
      if (!daily) dateMapByPdfPage[key] = pageNumber(weeklyPages[weekIdx]);
    }
  });
  const dayIndexByDate: Record<string, number> = {};
  dayKeys.forEach((key, i) => {
    dayIndexByDate[key] = i;
    if (daily) dateMapByPdfPage[key] = pageNumber(dailyPages[i]);
  });
  /** The page a date jumps to: its day page, or the weekly spread holding it */
  const pageForDate = (dateKey: string) =>
    daily ? dailyPages[dayIndexByDate[dateKey] ?? 0] : weeklyPages[weekIndexByDate[dateKey] ?? 0];

  // --- shared chrome ---------------------------------------------------------
  const topTabs: Array<{ label: string; target: PDFPage }> = [
    { label: String(year), target: pCover },
    ...monthlyPages.map((pg, idx) => ({ label: String(idx + 1), target: pg })),
    { label: 'MEMO', target: memoPages[0] },
  ];
  const TAB_MEMO = topTabs.length - 1;

  const drawChrome = (page: PDFPage, activeTabIdx: number) => {
    rect(page, 0, 0, W, H, C_FRAME);
    rect(page, M, SHEET_TOP, W - 2 * M, H - SHEET_TOP - M, C_PAPER, C_BORDER, 0.8);
    const tabW = (W - 2 * M) / topTabs.length;
    topTabs.forEach((tab, idx) => {
      const tx = M + idx * tabW;
      const active = idx === activeTabIdx;
      rect(page, tx, M, tabW, active ? TAB_H + 1 : TAB_H, active ? C_PAPER : C_TAB, C_BORDER, 0.65);
      // Merge the active tab into the sheet
      if (active) rect(page, tx + 0.8, SHEET_TOP - 1.5, tabW - 1.6, 3, C_PAPER);
      text(page, tab.label, tx + tabW / 2, M + TAB_H / 2 + 3.4, {
        size: 9,
        bold: true,
        color: active ? C_INK : C_MUTED,
        align: 'center',
        maxWidth: tabW - 8,
      });
      link(page, tab.target, tx, M, tabW, TAB_H);
    });
  };

  type NavItem = { label: string; target: PDFPage; active?: boolean };
  /** Left: big number + spaced title + caption. Right: navigation buttons. Returns body top. */
  const drawHeader = (
    page: PDFPage,
    h: { big: string; title: string; caption: string; nav?: NavItem[]; color?: RGB; holiday?: string },
  ): number => {
    const { x, y, w } = content;
    const bigW = text(page, h.big, x, y + 33, { size: 36, bold: true, color: h.color });
    text(page, spaced(h.title), x + bigW + 14, y + 16, { size: 14, bold: true, color: h.color });
    const capW = text(page, h.caption, x + bigW + 14, y + 31, { size: 9, color: C_MUTED });
    if (h.holiday) korean(page, h.holiday, x + bigW + 14 + capW + 10, y + 31.3, { size: 9.5 });
    let right = x + w;
    const btnH = 24;
    for (const item of [...(h.nav ?? [])].reverse()) {
      const bw = Math.max(btnH, textWidth(item.label, 8.5, true) + 20);
      right -= bw;
      rect(page, right, y + 6, bw, btnH, item.active ? C_INK : C_SOFT, C_BORDER, 0.65);
      text(page, item.label, right + bw / 2, y + 6 + btnH / 2 + 3, {
        size: 8.5,
        bold: true,
        color: item.active ? C_PAPER : C_INK,
        align: 'center',
      });
      link(page, item.target, right, y + 6, bw, btnH);
      right -= 6;
    }
    hline(page, x, x + w, y + 46, 0.8, C_BORDER);
    return y + 60;
  };

  // =========================================================================
  // COVER
  // =========================================================================
  drawChrome(pCover, 0);
  {
    const cx = W / 2;
    const b20 = H * 0.45;
    text(pCover, String(year).slice(0, 2), cx, b20, { size: 124, bold: true, align: 'center' });
    text(pCover, String(year).slice(2), cx, b20 + 110, { size: 124, bold: true, align: 'center' });
    text(pCover, spaced('DIARY'), cx, b20 + 148, { size: 22, color: C_MUTED, align: 'center' });

    const pills: NavItem[] = [
      { label: 'KEY DATES', target: pIndex },
      { label: 'YEARLY PLAN', target: pYearly },
      { label: 'JANUARY', target: monthlyPages[0] },
      { label: 'MEMO', target: memoPages[0] },
    ];
    const pillW = 138;
    const pillH = 30;
    const gap = 14;
    const total = pills.length * pillW + (pills.length - 1) * gap;
    const py = b20 + 216;
    pills.forEach((pill, i) => {
      const px = cx - total / 2 + i * (pillW + gap);
      rect(pCover, px, py, pillW, pillH, C_SOFT, C_BORDER, 0.75);
      text(pCover, pill.label, px + pillW / 2, py + pillH / 2 + 3, { size: 8.5, bold: true, align: 'center' });
      link(pCover, pill.target, px, py, pillW, pillH);
    });
    text(pCover, `SYNCOTE  -  ${year} PLANNER`, cx, H - M - 26, { size: 9, color: C_MUTED, align: 'center' });
  }

  // =========================================================================
  // KEY DATES & HOLIDAYS (31 rows x 12 months)
  // =========================================================================
  drawChrome(pIndex, 0);
  {
    const bodyTop = drawHeader(pIndex, {
      big: String(year),
      title: 'KEY DATES',
      caption: 'KOREAN PUBLIC HOLIDAYS',
      nav: [{ label: 'YEARLY PLAN  >', target: pYearly }],
    });
    const { x, w, bottom } = content;
    const dayColW = 24;
    const colW = (w - dayColW) / 12;
    const headH = 20;
    const rowH = (bottom - bodyTop - headH) / 31;

    rect(pIndex, x, bodyTop, dayColW, headH, C_SOFT, C_BORDER, 0.6);
    for (let m = 1; m <= 12; m += 1) {
      const mx = x + dayColW + (m - 1) * colW;
      rect(pIndex, mx, bodyTop, colW, headH, C_SOFT, C_BORDER, 0.6);
      text(pIndex, `${pad2(m)} ${MONTH_ABBR[m - 1]}`, mx + colW / 2, bodyTop + headH / 2 + 2.7, {
        size: 7.5,
        bold: true,
        align: 'center',
      });
      link(pIndex, monthlyPages[m - 1], mx, bodyTop, colW, headH);
    }
    for (let day = 1; day <= 31; day += 1) {
      const ry = bodyTop + headH + (day - 1) * rowH;
      rect(pIndex, x, ry, dayColW, rowH, C_SOFT, C_BORDER, 0.5);
      text(pIndex, String(day), x + dayColW / 2, ry + rowH / 2 + 2.7, {
        size: 7.5,
        bold: true,
        color: C_MUTED,
        align: 'center',
      });
      for (let m = 1; m <= 12; m += 1) {
        const mx = x + dayColW + (m - 1) * colW;
        if (day > getUtcDaysInMonth(year, m)) {
          rect(pIndex, mx, ry, colW, rowH, C_DISABLED, C_BORDER, 0.45);
          continue;
        }
        const dateMs = Date.UTC(year, m - 1, day);
        const dow = new Date(dateMs).getUTCDay();
        const holiday = holidays[formatUtcDateKey(dateMs)];
        const fill = holiday ? C_HOLIDAY_TINT : dow === 0 ? C_SUN_TINT : dow === 6 ? C_SAT_TINT : C_PAPER;
        rect(pIndex, mx, ry, colW, rowH, fill, C_BORDER, 0.45);
        link(pIndex, pageForDate(formatUtcDateKey(dateMs)), mx, ry, colW, rowH);
        if (holiday) {
          korean(pIndex, holiday, mx + 4, ry + rowH / 2 + 2.5, { size: 7, maxWidth: colW - 8 });
        }
      }
    }
  }

  // =========================================================================
  // YEARLY PLAN (12 month cards)
  // =========================================================================
  drawChrome(pYearly, 0);
  {
    const bodyTop = drawHeader(pYearly, {
      big: String(year),
      title: 'YEARLY PLAN',
      caption: 'GOALS & PLANS BY MONTH',
      nav: [{ label: '<  KEY DATES', target: pIndex }],
    });
    const cols = portrait ? 3 : 4;
    const rows = 12 / cols;
    const gap = 14;
    const cardW = (content.w - (cols - 1) * gap) / cols;
    const cardH = (content.bottom - bodyTop - (rows - 1) * gap) / rows;
    for (let m = 0; m < 12; m += 1) {
      const bx = content.x + (m % cols) * (cardW + gap);
      const by = bodyTop + Math.floor(m / cols) * (cardH + gap);
      const hdrH = 26;
      rect(pYearly, bx, by, cardW, cardH, C_PAPER, C_BORDER, 0.8);
      rect(pYearly, bx, by, cardW, hdrH, C_SOFT, C_BORDER, 0.8);
      text(pYearly, `${pad2(m + 1)}  ${MONTH_ABBR[m]}`, bx + 10, by + hdrH / 2 + 4, { size: 11, bold: true });
      text(pYearly, '>', bx + cardW - 10, by + hdrH / 2 + 4, { size: 10, bold: true, color: C_MUTED, align: 'right' });
      link(pYearly, monthlyPages[m], bx, by, cardW, hdrH);
      grid(pYearly, bx, by + hdrH, cardW, cardH - hdrH, 14, 0.35);
    }
  }

  // =========================================================================
  // MONTHLY CALENDARS (Sun–Sat rows, week tabs on the left)
  // =========================================================================
  monthlyPages.forEach((page, mIdx) => {
    const month = mIdx + 1;
    drawChrome(page, month);
    const nav: NavItem[] = [];
    if (mIdx > 0) nav.push({ label: `<  ${MONTH_ABBR[mIdx - 1]}`, target: monthlyPages[mIdx - 1] });
    nav.push({ label: 'HABIT & MOOD', target: trackerPages[mIdx] });
    if (mIdx < 11) nav.push({ label: `${MONTH_ABBR[mIdx + 1]}  >`, target: monthlyPages[mIdx + 1] });
    const bodyTop = drawHeader(page, { big: pad2(month), title: MONTH_FULL[mIdx], caption: String(year), nav });

    const stripW = 40;
    const calX = content.x + stripW;
    const cellW = (content.w - stripW) / 7;
    const dowH = 22;
    WEEKDAY_SUN_FIRST.forEach((wd, col) => {
      text(page, wd, calX + col * cellW + cellW / 2, bodyTop + 14, {
        size: 10,
        bold: true,
        color: dayColor(col, false),
        align: 'center',
      });
    });

    const firstDow = getUtcFirstDayOfMonth(year, month);
    const daysInMonth = getUtcDaysInMonth(year, month);
    const numRows = Math.ceil((firstDow + daysInMonth) / 7);
    const gridTop = bodyTop + dowH;
    const cellH = (content.bottom - gridTop) / numRows;

    for (let row = 0; row < numRows; row += 1) {
      const ry = gridTop + row * cellH;
      // The weekly spread (Mon–Sun) holding most of this Sun–Sat row: first in-month day after Sunday
      let repKey: string | null = null;
      let sundayKey: string | null = null;
      let firstKey: string | null = null;
      for (let col = 0; col < 7; col += 1) {
        const dNum = row * 7 + col - firstDow + 1;
        if (dNum < 1 || dNum > daysInMonth) continue;
        const dk = formatUtcDateKey(Date.UTC(year, mIdx, dNum));
        firstKey ??= dk;
        if (col === 0) sundayKey = dk;
        else if (!repKey) repKey = dk;
      }
      const weekKey = repKey ?? sundayKey;
      const weekIdx = weekKey ? (weekIndexByDate[weekKey] ?? 0) : 0;

      rect(page, content.x, ry, stripW, cellH, C_SOFT, C_BORDER, 0.7);
      text(page, `W${pad2(weekIdx + 1)}`, content.x + stripW / 2, ry + cellH / 2 + 3, {
        size: 9,
        bold: true,
        color: C_MUTED,
        align: 'center',
      });
      // Weekly diary: that week's spread. Daily diary: the row's first day.
      link(page, daily ? pageForDate(firstKey ?? dayKeys[0]) : weeklyPages[weekIdx], content.x, ry, stripW, cellH);

      for (let col = 0; col < 7; col += 1) {
        const cx = calX + col * cellW;
        const dNum = row * 7 + col - firstDow + 1;
        const inMonth = dNum >= 1 && dNum <= daysInMonth;
        rect(page, cx, ry, cellW, cellH, inMonth ? C_PAPER : rgb(0.985, 0.986, 0.99), C_BORDER, 0.65);
        if (!inMonth) continue;
        const dateKey = formatUtcDateKey(Date.UTC(year, mIdx, dNum));
        const holiday = holidays[dateKey];
        // Only the date number jumps to its page (the rest of the cell is for writing)
        link(page, pageForDate(dateKey), cx, ry, 34, 24);
        const numW = text(page, String(dNum), cx + 8, ry + 17, {
          size: 11.5,
          bold: true,
          color: dayColor(col, Boolean(holiday)),
        });
        if (holiday) {
          korean(page, holiday, cx + 8 + numW + 5, ry + 16.7, { size: 8.5, maxWidth: cellW - numW - 18 });
        }
      }
    }
  });

  // =========================================================================
  // MONTHLY HABIT & MOOD (mood calendar + habit table blocks, goals / review)
  // =========================================================================
  const linedBox = (page: PDFPage, label: string, x: number, y: number, w: number, h: number) => {
    rect(page, x, y, w, h, C_PAPER, C_BORDER, 0.8);
    text(page, spaced(label), x + 14, y + 22, { size: 10, bold: true });
    hline(page, x + 12, x + w - 12, y + 32, 0.75, C_BORDER);
    for (let ly = y + 32 + 26; ly < y + h - 8; ly += 26) hline(page, x + 12, x + w - 12, ly);
  };
  trackerPages.forEach((page, mIdx) => {
    const month = mIdx + 1;
    drawChrome(page, month);
    const nav: NavItem[] = [];
    if (mIdx > 0) nav.push({ label: `<  ${MONTH_ABBR[mIdx - 1]}`, target: trackerPages[mIdx - 1] });
    nav.push({ label: 'CALENDAR', target: monthlyPages[mIdx] });
    if (mIdx < 11) nav.push({ label: `${MONTH_ABBR[mIdx + 1]}  >`, target: trackerPages[mIdx + 1] });
    const bodyTop = drawHeader(page, {
      big: pad2(month),
      title: 'HABIT & MOOD',
      caption: `${MONTH_FULL[mIdx]}  ${year}`,
      nav,
    });
    const monthKey = `${year}-${pad2(month)}`;
    const gap = 14;
    const { x, w, bottom } = content;
    // Top: mood calendar (left) + goals / review (right). Bottom: habit table.
    const habitH = Math.round((bottom - bodyTop) * (portrait ? 0.3 : 0.38));
    const topH = bottom - bodyTop - habitH - gap;
    const moodW = Math.round(w * (portrait ? 0.56 : 0.47));
    placeBlock(page, { trackerType: 'mood-month', month: monthKey }, x, bodyTop, moodW, topH);
    const sideX = x + moodW + gap;
    const sideW = w - moodW - gap;
    const boxH = (topH - gap) / 2;
    linedBox(page, 'GOALS', sideX, bodyTop, sideW, boxH);
    linedBox(page, 'REVIEW', sideX, bodyTop + boxH + gap, sideW, boxH);
    placeBlock(page, { trackerType: 'habit-month', month: monthKey }, x, bottom - habitH, w, habitH);
  });

  // =========================================================================
  // WEEKLY SPREADS (checklist + Mon–Sun cards)
  // =========================================================================
  weeklyPages.forEach((page, weekIdx) => {
    const mondayMs = weekMondays[weekIdx];
    const month = getPrimaryMonthForWeek(mondayMs, year);
    drawChrome(page, month);
    const nav: NavItem[] = [{ label: `${MONTH_ABBR[month - 1]}  CALENDAR`, target: monthlyPages[month - 1] }];
    if (weekIdx > 0) nav.push({ label: '<  PREV', target: weeklyPages[weekIdx - 1] });
    if (weekIdx < weeklyPages.length - 1) nav.push({ label: 'NEXT  >', target: weeklyPages[weekIdx + 1] });
    const sundayMs = mondayMs + 6 * DAY_MS;
    const bodyTop = drawHeader(page, {
      big: pad2(weekIdx + 1),
      title: 'WEEK',
      caption: `${formatUtcMonthDay(mondayMs)} - ${formatUtcMonthDay(sundayMs)}  ·  ${year}`,
      nav,
    });

    const cols = portrait ? 2 : 4;
    const rows = 8 / cols;
    const gapX = 14;
    const gapY = 14;
    const cardW = (content.w - (cols - 1) * gapX) / cols;
    const cardH = (content.bottom - bodyTop - (rows - 1) * gapY) / rows;
    const slot = (i: number) => ({
      x: content.x + (i % cols) * (cardW + gapX),
      y: bodyTop + Math.floor(i / cols) * (cardH + gapY),
    });

    // Slot 0: checklist + this week's habit & mood block
    // (stacked in a tall card, side by side in a wide one)
    {
      const { x, y } = slot(0);
      const wide = cardW > cardH * 1.3;
      const listW = wide ? Math.round(cardW * 0.44) : cardW;
      const blockH = wide ? cardH - 8 : Math.round(cardH * 0.52);
      const listBottom = wide ? y + cardH - 8 : y + cardH - blockH - 6;
      rect(page, x, y, cardW, cardH, C_SOFT, C_BORDER, 0.85);
      text(page, spaced('CHECKLIST'), x + listW / 2, y + 24, { size: 11, bold: true, align: 'center' });
      hline(page, x + 12, x + listW - 12, y + 36, 0.75, C_BORDER);
      const pitch = 25;
      for (let ly = y + 36 + pitch; ly < listBottom; ly += pitch) {
        rect(page, x + 14, ly - 10.5, 9, 9, C_PAPER, C_MUTED, 0.85);
        hline(page, x + 29, x + listW - 14, ly, 0.55, C_BORDER);
      }
      const week = { trackerType: 'habit-week' as const, dateKey: formatUtcDateKey(mondayMs) };
      if (wide) placeBlock(page, week, x + listW, y + 4, cardW - listW - 4, blockH);
      else placeBlock(page, week, x + 4, y + cardH - blockH - 4, cardW - 8, blockH);
    }

    // Slots 1..7: Mon..Sun
    for (let d = 0; d < 7; d += 1) {
      const { x, y } = slot(d + 1);
      const dayMs = mondayMs + d * DAY_MS;
      const dateKey = formatUtcDateKey(dayMs);
      const holiday = holidays[dateKey];
      const inYear = new Date(dayMs).getUTCFullYear() === year;
      rect(page, x, y, cardW, cardH, inYear ? C_PAPER : rgb(0.985, 0.986, 0.99), C_BORDER, 0.8);
      const color = dayColor((d + 1) % 7, Boolean(holiday));
      const dateW = text(page, formatUtcMonthDay(dayMs), x + 14, y + 24, { size: 12.5, bold: true, color });
      const wdW = text(page, WEEKDAY_MON_FIRST[d], x + 14 + dateW + 7, y + 24, { size: 9, bold: true, color });
      if (inYear) {
        link(page, monthlyPages[new Date(dayMs).getUTCMonth()], x + 8, y + 6, dateW + wdW + 19, 26);
      }
      if (holiday) {
        korean(page, holiday, x + cardW - 14, y + 23.5, {
          size: 8.5,
          align: 'right',
          maxWidth: Math.max(30, cardW - 28 - dateW - 40),
        });
      }
      hline(page, x + 12, x + cardW - 12, y + 36, 0.75, C_BORDER);
      const pitch = 27;
      for (let ly = y + 36 + pitch; ly < y + cardH - 8; ly += pitch) hline(page, x + 12, x + cardW - 12, ly);
    }
  });

  // =========================================================================
  // DAILY PAGES (today's mood & habits, to-do, notes)
  // =========================================================================
  const checkBox = (page: PDFPage, label: string, x: number, y: number, w: number, h: number) => {
    rect(page, x, y, w, h, C_SOFT, C_BORDER, 0.8);
    text(page, spaced(label), x + 14, y + 22, { size: 10, bold: true });
    hline(page, x + 12, x + w - 12, y + 32, 0.75, C_BORDER);
    for (let ly = y + 32 + 26; ly < y + h - 8; ly += 26) {
      rect(page, x + 14, ly - 10.5, 9, 9, C_PAPER, C_MUTED, 0.85);
      hline(page, x + 29, x + w - 14, ly, 0.55, C_BORDER);
    }
  };
  const WEEKDAY_FULL = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  dailyPages.forEach((page, i) => {
    const dateKey = dayKeys[i];
    const d = new Date(`${dateKey}T00:00:00Z`);
    const mIdx = d.getUTCMonth();
    const dow = d.getUTCDay();
    const holiday = holidays[dateKey];
    drawChrome(page, mIdx + 1);
    const nav: NavItem[] = [{ label: `${MONTH_ABBR[mIdx]}  CALENDAR`, target: monthlyPages[mIdx] }];
    if (i > 0) nav.push({ label: '<  PREV', target: dailyPages[i - 1] });
    if (i < dailyPages.length - 1) nav.push({ label: 'NEXT  >', target: dailyPages[i + 1] });
    const bodyTop = drawHeader(page, {
      big: pad2(d.getUTCDate()),
      title: WEEKDAY_FULL[dow],
      caption: `${MONTH_FULL[mIdx]}  ${year}`,
      nav,
      color: dayColor(dow, Boolean(holiday)),
      holiday,
    });
    const { x, w, bottom } = content;
    const gap = 14;
    const bodyH = bottom - bodyTop;
    if (portrait) {
      const topH = Math.round(bodyH * 0.34);
      const half = (w - gap) / 2;
      placeBlock(page, { trackerType: 'today', dateKey }, x, bodyTop, half, topH);
      checkBox(page, 'TO DO', x + half + gap, bodyTop, half, topH);
      linedBox(page, 'NOTES', x, bodyTop + topH + gap, w, bodyH - topH - gap);
    } else {
      const leftW = Math.round(w * 0.36);
      const todayH = Math.round(bodyH * 0.46);
      placeBlock(page, { trackerType: 'today', dateKey }, x, bodyTop, leftW, todayH);
      checkBox(page, 'TO DO', x, bodyTop + todayH + gap, leftW, bodyH - todayH - gap);
      linedBox(page, 'NOTES', x + leftW + gap, bodyTop, w - leftW - gap, bodyH);
    }
  });

  // =========================================================================
  // MEMO (grid paper)
  // =========================================================================
  memoPages.forEach((page, mIdx) => {
    drawChrome(page, TAB_MEMO);
    const bodyTop = drawHeader(page, {
      big: pad2(mIdx + 1),
      title: 'MEMO',
      caption: String(year),
      nav: memoPages.map((target, j) => ({ label: String(j + 1), target, active: j === mIdx })),
    });
    const h = content.bottom - bodyTop;
    rect(page, content.x, bodyTop, content.w, h, C_PAPER, C_BORDER, 0.85);
    grid(page, content.x, bodyTop, content.w, h, 18);
  });

  const pdfBytes = await doc.save();
  return {
    pdfBytes,
    dailyPageNumber: dateMapByPdfPage[formatLocalDateKey(referenceDate)] ?? 1,
    dateMapByPdfPage,
    pageCount: doc.getPageCount(),
    trackerBlocks,
    orientation,
    layout,
  };
}
