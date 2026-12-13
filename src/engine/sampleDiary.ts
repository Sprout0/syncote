import { PDFArray, PDFDocument, PDFName, PDFPage, StandardFonts, degrees, rgb } from 'pdf-lib';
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

export interface SampleDiaryPdfResult {
  pdfBytes: Uint8Array;
  /** 1-based page number recommended for initial open (matching weekly page if in range, else 1 Cover) */
  dailyPageNumber: number;
  /** YYYY-MM-DD -> 1-based PDF page number */
  dateMapByPdfPage: Record<string, number>;
  /** Total page count (71) */
  pageCount: number;
}

const MONTH_FULL_SPACED = [
  'J A N U A R Y',
  'F E B R U A R Y',
  'M A R C H',
  'A P R I L',
  'M A Y',
  'J U N E',
  'J U L Y',
  'A U G U S T',
  'S E P T E M B E R',
  'O C T O B E R',
  'N O V E M B E R',
  'D E C E M B E R',
];

const MONTH_ABBR = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
];

const WEEKDAY_SUN_FIRST = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const WEEKDAY_MON_FIRST = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

const DAY_MS = 86_400_000;

function formatUtcDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatUtcMonthDay(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${m}.${day}`;
}

function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getUtcDaysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function getUtcFirstDayOfMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12 - 1, 1)).getUTCDay();
}

function build2027Weeks(): number[] {
  const jan1Ms = Date.UTC(DIARY_YEAR, 0, 1);
  const jan1WeekdaySun0 = new Date(jan1Ms).getUTCDay();
  const mondayOffset = (jan1WeekdaySun0 + 6) % 7; // 2027-01-01 is Fri(5) -> offset 4 -> 2026-12-28
  const firstMondayMs = jan1Ms - mondayOffset * DAY_MS;
  const weeks: number[] = [];
  for (let i = 0; i < 53; i += 1) {
    weeks.push(firstMondayMs + i * 7 * DAY_MS);
  }
  return weeks;
}

function getPrimaryMonthForWeek(weekMondayMs: number): number {
  const thursday = new Date(weekMondayMs + 3 * DAY_MS);
  const y = thursday.getUTCFullYear();
  if (y < DIARY_YEAR) return 1;
  if (y > DIARY_YEAR) return 12;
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

export async function generateSampleDiaryPdf(
  referenceDate: Date = new Date(),
): Promise<SampleDiaryPdfResult> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Syncote ${DIARY_YEAR} Digital Diary`);
  doc.setAuthor('Syncote');
  doc.setSubject('2027 Minimalist Hyperlinked Diary (Monthly, Weekly Diary, Weekly Checklist, Memo)');

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Landscape 4:3 (matching reference diary dimensions)
  const W = 1024;
  const H = 768;

  // Palette
  const frameBg = rgb(0.955, 0.956, 0.962);
  const paperWhite = rgb(1, 1, 1);
  const tabInactiveBg = rgb(0.918, 0.922, 0.932);
  const borderLight = rgb(0.84, 0.85, 0.88);
  const gridLight = rgb(0.9, 0.91, 0.93);
  const softFill = rgb(0.968, 0.97, 0.977);
  const disabledFill = rgb(0.945, 0.947, 0.953);
  const inkDark = rgb(0.27, 0.28, 0.32);
  const inkMuted = rgb(0.54, 0.56, 0.6);
  const watermarkGray = rgb(0.91, 0.915, 0.928);
  const holidayRed = rgb(0.77, 0.27, 0.27);
  const satBlue = rgb(0.28, 0.45, 0.72);

  // Sheet & tab bar geometry
  const sheetX = 14;
  const sheetY = 16;
  const sheetW = W - sheetX * 2; // 996
  const sheetH = 708; // top edge = 724
  const tabY = sheetY + sheetH; // 724
  const tabH = 32;
  const tabCount = 14;
  const tabW = sheetW / tabCount;

  // 1. Pre-allocate all 71 pages so forward/backward hyperlinks can reference any PDFPage directly
  const pCover = doc.addPage([W, H]); // Page 1
  const pAnnualIndex = doc.addPage([W, H]); // Page 2
  const pYearlyPlan = doc.addPage([W, H]); // Page 3

  const monthlyPages: PDFPage[] = []; // Pages 4..15
  for (let m = 0; m < 12; m += 1) {
    monthlyPages.push(doc.addPage([W, H]));
  }

  const weekMondays = build2027Weeks(); // 53 weeks
  const weeklyPages: PDFPage[] = []; // Pages 16..68
  for (let w = 0; w < weekMondays.length; w += 1) {
    weeklyPages.push(doc.addPage([W, H]));
  }

  const memoPages: PDFPage[] = []; // Pages 69..71
  for (let i = 0; i < 3; i += 1) {
    memoPages.push(doc.addPage([W, H]));
  }

  // Date -> 1-based weekly PDF page number (16..68)
  const dateMapByPdfPage: Record<string, number> = {};
  weekMondays.forEach((mondayMs, weekIdx) => {
    const pdfPageNum = 16 + weekIdx;
    for (let d = 0; d < 7; d += 1) {
      dateMapByPdfPage[formatUtcDateKey(mondayMs + d * DAY_MS)] = pdfPageNum;
    }
  });

  // Top 14 tabs definition: <, 1..12, memo
  const topTabs: Array<{ label: string; target: PDFPage }> = [
    { label: '<', target: pCover },
    ...monthlyPages.map((pg, idx) => ({ label: String(idx + 1), target: pg })),
    { label: 'memo', target: memoPages[0] },
  ];

  const drawChrome = (page: PDFPage, activeTabIdx: number) => {
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: frameBg });
    page.drawRectangle({
      x: sheetX,
      y: sheetY,
      width: sheetW,
      height: sheetH,
      color: paperWhite,
      borderColor: borderLight,
      borderWidth: 0.8,
    });

    topTabs.forEach((tab, idx) => {
      const tx = sheetX + idx * tabW;
      const isActive = idx === activeTabIdx;

      page.drawRectangle({
        x: tx,
        y: tabY,
        width: tabW,
        height: isActive ? tabH + 2 : tabH,
        color: isActive ? paperWhite : tabInactiveBg,
        borderColor: borderLight,
        borderWidth: 0.65,
      });

      if (isActive) {
        // Erase bottom seam between active tab and sheet
        page.drawRectangle({
          x: tx + 0.8,
          y: tabY - 1.2,
          width: tabW - 1.6,
          height: 2.6,
          color: paperWhite,
        });
      }

      const fontSize = tab.label === 'memo' ? 9 : 9.5;
      const labelW = fontBold.widthOfTextAtSize(tab.label, fontSize);
      page.drawText(tab.label, {
        x: tx + (tabW - labelW) / 2,
        y: tabY + 11,
        size: fontSize,
        font: fontBold,
        color: isActive ? inkDark : inkMuted,
      });

      addInternalLinkAnnotation(doc, page, tab.target, tx, tabY, tabW, tabH);
    });
  };

  // =========================================================================
  // PAGE 1: COVER (20 / 27 DIARY)
  // =========================================================================
  drawChrome(pCover, 0);

  const cov20W = fontBold.widthOfTextAtSize('20', 124);
  const cov27W = fontBold.widthOfTextAtSize('27', 124);
  const covDiaryLabel = 'D I A R Y';
  const covDiaryW = fontRegular.widthOfTextAtSize(covDiaryLabel, 22);

  pCover.drawText('20', {
    x: (W - cov20W) / 2,
    y: 422,
    size: 124,
    font: fontBold,
    color: inkDark,
  });
  pCover.drawText('27', {
    x: (W - cov27W) / 2,
    y: 312,
    size: 124,
    font: fontBold,
    color: inkDark,
  });
  pCover.drawText(covDiaryLabel, {
    x: (W - covDiaryW) / 2,
    y: 274,
    size: 22,
    font: fontRegular,
    color: inkMuted,
  });

  // Minimalist quick-jump pills on cover
  const coverPills: Array<{ label: string; target: PDFPage }> = [
    { label: 'ANNUAL HOLIDAYS', target: pAnnualIndex },
    { label: 'YEARLY PLAN', target: pYearlyPlan },
    { label: 'JANUARY', target: monthlyPages[0] },
    { label: 'MEMO', target: memoPages[0] },
  ];
  const pillW = 138;
  const pillH = 28;
  const pillGap = 14;
  const totalPillsW = coverPills.length * pillW + (coverPills.length - 1) * pillGap;
  const pillStartX = (W - totalPillsW) / 2;
  const pillY = 178;

  coverPills.forEach((pill, i) => {
    const px = pillStartX + i * (pillW + pillGap);
    pCover.drawRectangle({
      x: px,
      y: pillY,
      width: pillW,
      height: pillH,
      color: softFill,
      borderColor: borderLight,
      borderWidth: 0.75,
    });
    const tw = fontBold.widthOfTextAtSize(pill.label, 8.5);
    pCover.drawText(pill.label, {
      x: px + (pillW - tw) / 2,
      y: pillY + 10.5,
      size: 8.5,
      font: fontBold,
      color: inkDark,
    });
    addInternalLinkAnnotation(doc, pCover, pill.target, px, pillY, pillW, pillH);
  });

  const subMark = `SYNCOTE  •  ${DIARY_YEAR} PLANNER`;
  const subMarkW = fontRegular.widthOfTextAtSize(subMark, 9);
  pCover.drawText(subMark, {
    x: (W - subMarkW) / 2,
    y: 42,
    size: 9,
    font: fontRegular,
    color: inkMuted,
  });

  // =========================================================================
  // PAGE 2: ANNUAL KEY DATES & 2027 KOREAN HOLIDAY TRACKER
  // =========================================================================
  drawChrome(pAnnualIndex, 0);

  pAnnualIndex.drawText(`${DIARY_YEAR} ANNUAL KEY DATES & HOLIDAYS`, {
    x: 34,
    y: 696,
    size: 11,
    font: fontBold,
    color: inkDark,
  });

  const yearlyLinkLabel = 'YEARLY PLAN ->';
  const yearlyLinkW = 104;
  pAnnualIndex.drawRectangle({
    x: 886,
    y: 690,
    width: yearlyLinkW,
    height: 20,
    color: softFill,
    borderColor: borderLight,
    borderWidth: 0.65,
  });
  pAnnualIndex.drawText(yearlyLinkLabel, {
    x: 899,
    y: 696.5,
    size: 8,
    font: fontBold,
    color: inkDark,
  });
  addInternalLinkAnnotation(doc, pAnnualIndex, pYearlyPlan, 886, 690, yearlyLinkW, 20);

  const idxLeft = 34;
  const idxNumColW = 24;
  const idxMonthColW = (990 - (idxLeft + idxNumColW)) / 12; // ~77.67
  const idxHeaderY = 664;
  const idxHeaderH = 20;
  const idxRowH = 20;

  // Corner box
  pAnnualIndex.drawRectangle({
    x: idxLeft,
    y: idxHeaderY,
    width: idxNumColW,
    height: idxHeaderH,
    color: softFill,
    borderColor: borderLight,
    borderWidth: 0.6,
  });

  for (let m = 1; m <= 12; m += 1) {
    const mx = idxLeft + idxNumColW + (m - 1) * idxMonthColW;
    pAnnualIndex.drawRectangle({
      x: mx,
      y: idxHeaderY,
      width: idxMonthColW,
      height: idxHeaderH,
      color: softFill,
      borderColor: borderLight,
      borderWidth: 0.6,
    });
    const mTitle = `${String(m).padStart(2, '0')} ${MONTH_ABBR[m - 1]}`;
    const mTitleW = fontBold.widthOfTextAtSize(mTitle, 7.5);
    pAnnualIndex.drawText(mTitle, {
      x: mx + (idxMonthColW - mTitleW) / 2,
      y: idxHeaderY + 7,
      size: 7.5,
      font: fontBold,
      color: inkDark,
    });
    addInternalLinkAnnotation(doc, pAnnualIndex, monthlyPages[m - 1], mx, idxHeaderY, idxMonthColW, idxHeaderH);
  }

  for (let day = 1; day <= 31; day += 1) {
    const ry = idxHeaderY - day * idxRowH;
    pAnnualIndex.drawRectangle({
      x: idxLeft,
      y: ry,
      width: idxNumColW,
      height: idxRowH,
      color: softFill,
      borderColor: borderLight,
      borderWidth: 0.5,
    });
    const dStr = String(day);
    const dStrW = fontBold.widthOfTextAtSize(dStr, 7.5);
    pAnnualIndex.drawText(dStr, {
      x: idxLeft + (idxNumColW - dStrW) / 2,
      y: ry + 7,
      size: 7.5,
      font: fontBold,
      color: inkMuted,
    });

    for (let m = 1; m <= 12; m += 1) {
      const mx = idxLeft + idxNumColW + (m - 1) * idxMonthColW;
      const daysInThisMonth = getUtcDaysInMonth(DIARY_YEAR, m);
      if (day > daysInThisMonth) {
        pAnnualIndex.drawRectangle({
          x: mx,
          y: ry,
          width: idxMonthColW,
          height: idxRowH,
          color: disabledFill,
          borderColor: borderLight,
          borderWidth: 0.45,
        });
        continue;
      }

      const dateMs = Date.UTC(DIARY_YEAR, m - 1, day);
      const dow = new Date(dateMs).getUTCDay(); // 0=Sun, 6=Sat
      const dateKey = formatUtcDateKey(dateMs);
      const holidayName = KOREAN_HOLIDAYS_2027[dateKey];
      const isWeekend = dow === 0 || dow === 6;

      pAnnualIndex.drawRectangle({
        x: mx,
        y: ry,
        width: idxMonthColW,
        height: idxRowH,
        color: holidayName ? rgb(0.996, 0.965, 0.965) : isWeekend ? softFill : paperWhite,
        borderColor: borderLight,
        borderWidth: 0.45,
      });

      if (holidayName) {
        drawKoreanVectorText(pAnnualIndex, holidayName, {
          x: mx + 4,
          y: ry + 7,
          size: 7,
          color: holidayRed,
          maxWidth: idxMonthColW - 8,
        });
      } else if (dow === 0) {
        pAnnualIndex.drawText('s', {
          x: mx + idxMonthColW - 10,
          y: ry + 7,
          size: 7.5,
          font: fontRegular,
          color: holidayRed,
        });
      } else if (dow === 6) {
        pAnnualIndex.drawText('s', {
          x: mx + idxMonthColW - 10,
          y: ry + 7,
          size: 7.5,
          font: fontRegular,
          color: satBlue,
        });
      }
    }
  }

  // =========================================================================
  // PAGE 3: 2027 YEARLY PLAN GRID (4 x 3 MONTHS WITH FINE GRID)
  // =========================================================================
  drawChrome(pYearlyPlan, 0);

  pYearlyPlan.drawText(String(DIARY_YEAR), {
    x: 34,
    y: 632,
    size: 82,
    font: fontBold,
    color: inkDark,
  });
  pYearlyPlan.drawText('Y E A R L Y   P L A N', {
    x: 234,
    y: 642,
    size: 16,
    font: fontRegular,
    color: inkMuted,
  });

  const backHolidaysLabel = '<- ANNUAL HOLIDAYS';
  pYearlyPlan.drawRectangle({
    x: 866,
    y: 640,
    width: 124,
    height: 22,
    color: softFill,
    borderColor: borderLight,
    borderWidth: 0.65,
  });
  pYearlyPlan.drawText(backHolidaysLabel, {
    x: 879,
    y: 647.5,
    size: 8,
    font: fontBold,
    color: inkDark,
  });
  addInternalLinkAnnotation(doc, pYearlyPlan, pAnnualIndex, 866, 640, 124, 22);

  const ypLeft = 34;
  const ypTop = 610;
  const ypColGap = 14;
  const ypRowGap = 14;
  const ypBoxW = (956 - 3 * ypColGap) / 4; // 228.5
  const ypBoxH = 180;

  for (let m = 0; m < 12; m += 1) {
    const col = m % 4;
    const row = Math.floor(m / 4);
    const bx = ypLeft + col * (ypBoxW + ypColGap);
    const by = ypTop - (row + 1) * ypBoxH - row * ypRowGap;

    pYearlyPlan.drawRectangle({
      x: bx,
      y: by,
      width: ypBoxW,
      height: ypBoxH,
      color: paperWhite,
      borderColor: borderLight,
      borderWidth: 0.8,
    });

    // Header bar
    const hdrH = 26;
    pYearlyPlan.drawRectangle({
      x: bx,
      y: by + ypBoxH - hdrH,
      width: ypBoxW,
      height: hdrH,
      color: softFill,
      borderColor: borderLight,
      borderWidth: 0.8,
    });
    const mNum = String(m + 1).padStart(2, '0');
    pYearlyPlan.drawText(`${mNum}  ${MONTH_ABBR[m]}`, {
      x: bx + 10,
      y: by + ypBoxH - 18,
      size: 11,
      font: fontBold,
      color: inkDark,
    });
    addInternalLinkAnnotation(doc, pYearlyPlan, monthlyPages[m], bx, by + ypBoxH - hdrH, ypBoxW, hdrH);

    // Subtle internal grid lines inside yearly month card
    const bodyTop = by + ypBoxH - hdrH;
    const step = 14;
    for (let gx = bx + step; gx < bx + ypBoxW - 1; gx += step) {
      pYearlyPlan.drawLine({
        start: { x: gx, y: by + 2 },
        end: { x: gx, y: bodyTop - 2 },
        thickness: 0.35,
        color: gridLight,
      });
    }
    for (let gy = by + step; gy < bodyTop - 1; gy += step) {
      pYearlyPlan.drawLine({
        start: { x: bx + 2, y: gy },
        end: { x: bx + ypBoxW - 2, y: gy },
        thickness: 0.35,
        color: gridLight,
      });
    }
  }

  // =========================================================================
  // PAGES 4-15: 12 MONTHLY CALENDAR PAGES (SUN - SAT + LEFT 1week..6week TABS)
  // =========================================================================
  for (let mIdx = 0; mIdx < 12; mIdx += 1) {
    const monthNum = mIdx + 1;
    const page = monthlyPages[mIdx];
    drawChrome(page, monthNum);

    const monthWatermark = String(monthNum).padStart(2, '0');
    const wmW = fontBold.widthOfTextAtSize(monthWatermark, 62);
    page.drawText(monthWatermark, {
      x: (W - wmW) / 2,
      y: 650,
      size: 62,
      font: fontBold,
      color: watermarkGray,
    });

    const mSpaced = MONTH_FULL_SPACED[mIdx];
    const mSpacedW = fontBold.widthOfTextAtSize(mSpaced, 20);
    page.drawText(mSpaced, {
      x: (W - mSpacedW) / 2,
      y: 668,
      size: 20,
      font: fontBold,
      color: inkDark,
    });

    const yearLabel = String(DIARY_YEAR);
    const yearW = fontRegular.widthOfTextAtSize(yearLabel, 9.5);
    page.drawText(yearLabel, {
      x: (W - yearW) / 2,
      y: 646,
      size: 9.5,
      font: fontRegular,
      color: inkMuted,
    });

    // Prev / Next Month subtle nav links
    if (mIdx > 0) {
      const prevTxt = `< ${MONTH_ABBR[mIdx - 1]}`;
      page.drawText(prevTxt, { x: 42, y: 662, size: 9, font: fontBold, color: inkMuted });
      addInternalLinkAnnotation(doc, page, monthlyPages[mIdx - 1], 36, 650, 64, 30);
    }
    if (mIdx < 11) {
      const nextTxt = `${MONTH_ABBR[mIdx + 1]} >`;
      const nw = fontBold.widthOfTextAtSize(nextTxt, 9);
      page.drawText(nextTxt, { x: 982 - nw, y: 662, size: 9, font: fontBold, color: inkMuted });
      addInternalLinkAnnotation(doc, page, monthlyPages[mIdx + 1], 922, 650, 64, 30);
    }

    const calLeft = 74;
    const calRight = 986;
    const calW = calRight - calLeft; // 912
    const cellW = calW / 7;
    const weekStripLeft = 36;
    const weekStripW = calLeft - weekStripLeft; // 38

    const dowHeaderY = 610;
    WEEKDAY_SUN_FIRST.forEach((wd, col) => {
      const wdW = fontBold.widthOfTextAtSize(wd, 11);
      const color = col === 0 ? holidayRed : col === 6 ? satBlue : inkDark;
      page.drawText(wd, {
        x: calLeft + col * cellW + (cellW - wdW) / 2,
        y: dowHeaderY,
        size: 11,
        font: fontBold,
        color,
      });
    });

    const firstDow = getUtcFirstDayOfMonth(DIARY_YEAR, monthNum); // Sun=0..Sat=6
    const daysInMonth = getUtcDaysInMonth(DIARY_YEAR, monthNum);
    const numRows = Math.ceil((firstDow + daysInMonth) / 7); // 5 or 6

    const calTop = 598;
    const calBottom = 36;
    const cellH = (calTop - calBottom) / numRows;

    for (let row = 0; row < numRows; row += 1) {
      const ry = calTop - (row + 1) * cellH;

      // Determine target weekly page for this Sun..Sat calendar row
      let repDateKey: string | null = null;
      let fallbackSunKey: string | null = null;
      for (let col = 0; col < 7; col += 1) {
        const dNum = row * 7 + col - firstDow + 1;
        if (dNum >= 1 && dNum <= daysInMonth) {
          const dk = formatUtcDateKey(Date.UTC(DIARY_YEAR, monthNum - 1, dNum));
          if (col === 0) {
            fallbackSunKey = dk;
          } else if (!repDateKey) {
            repDateKey = dk;
          }
        }
      }
      const weekTargetKey = repDateKey ?? fallbackSunKey;
      const targetWeeklyPdfPage = weekTargetKey ? dateMapByPdfPage[weekTargetKey] : 16;
      const targetWeeklyPage = weeklyPages[Math.max(0, targetWeeklyPdfPage - 16)];

      // Left vertical week tab (`1week`..`6week`)
      page.drawRectangle({
        x: weekStripLeft,
        y: ry,
        width: weekStripW,
        height: cellH,
        color: softFill,
        borderColor: borderLight,
        borderWidth: 0.7,
      });
      const wkLabel = `${row + 1}week`;
      const wkLabelW = fontBold.widthOfTextAtSize(wkLabel, 11);
      page.drawText(wkLabel, {
        x: weekStripLeft + weekStripW / 2 + 4,
        y: ry + (cellH - wkLabelW) / 2,
        size: 11,
        font: fontBold,
        color: inkMuted,
        rotate: degrees(90),
      });
      addInternalLinkAnnotation(doc, page, targetWeeklyPage, weekStripLeft, ry, weekStripW, cellH);

      // 7 Day cells (SUN..SAT)
      for (let col = 0; col < 7; col += 1) {
        const cx = calLeft + col * cellW;
        const dNum = row * 7 + col - firstDow + 1;
        const inMonth = dNum >= 1 && dNum <= daysInMonth;

        page.drawRectangle({
          x: cx,
          y: ry,
          width: cellW,
          height: cellH,
          color: inMonth ? paperWhite : rgb(0.985, 0.986, 0.99),
          borderColor: borderLight,
          borderWidth: 0.65,
        });

        if (!inMonth) continue;

        const dateKey = formatUtcDateKey(Date.UTC(DIARY_YEAR, monthNum - 1, dNum));
        const holidayName = KOREAN_HOLIDAYS_2027[dateKey];
        const numColor =
          col === 0 || holidayName ? holidayRed : col === 6 ? satBlue : inkDark;

        const numStr = String(dNum);
        const numX = cx + 8;
        const numY = ry + cellH - 18;
        page.drawText(numStr, {
          x: numX,
          y: numY,
          size: 11.5,
          font: fontBold,
          color: numColor,
        });

        if (holidayName) {
          const numWidth = fontBold.widthOfTextAtSize(numStr, 11.5);
          drawKoreanVectorText(page, holidayName, {
            x: numX + numWidth + 5,
            y: numY + 0.3,
            size: 8.5,
            color: holidayRed,
            maxWidth: cellW - numWidth - 18,
          });
        }
      }
    }
  }

  // =========================================================================
  // PAGES 16-68: 53 WEEKLY DIARY PAGES (CHECKLIST + MON-SUN)
  // =========================================================================
  const gridLeft = 40;
  const gridRight = 984;
  const colGap = 14;
  const rowGap = 16;
  const cardW = (gridRight - gridLeft - colGap * 3) / 4; // 225.5
  const row1Top = 636;
  const gridBottom = 34;
  const cardH = (row1Top - gridBottom - rowGap) / 2; // 293
  const row2Top = row1Top - cardH - rowGap;

  weekMondays.forEach((mondayMs, weekIdx) => {
    const page = weeklyPages[weekIdx];
    const primaryMonth = getPrimaryMonthForWeek(mondayMs);
    drawChrome(page, primaryMonth);

    const monthWatermark = String(primaryMonth).padStart(2, '0');
    const wmW = fontBold.widthOfTextAtSize(monthWatermark, 58);
    page.drawText(monthWatermark, {
      x: (W - wmW) / 2,
      y: 652,
      size: 58,
      font: fontBold,
      color: watermarkGray,
    });

    const weeklyTitle = 'W E E K L Y';
    const weeklyTitleW = fontBold.widthOfTextAtSize(weeklyTitle, 21);
    page.drawText(weeklyTitle, {
      x: (W - weeklyTitleW) / 2,
      y: 672,
      size: 21,
      font: fontBold,
      color: inkDark,
    });

    const sundayMs = mondayMs + 6 * DAY_MS;
    const rangeLabel = `${formatUtcMonthDay(mondayMs)} - ${formatUtcMonthDay(sundayMs)}`;
    const rangeW = fontRegular.widthOfTextAtSize(rangeLabel, 9.5);
    page.drawText(rangeLabel, {
      x: (W - rangeW) / 2,
      y: 651,
      size: 9.5,
      font: fontRegular,
      color: inkMuted,
    });

    // Header link returning to corresponding Monthly page
    addInternalLinkAnnotation(doc, page, monthlyPages[primaryMonth - 1], 418, 646, 188, 66);

    // Subtle PREV / NEXT week nav
    if (weekIdx > 0) {
      const prevLbl = '< PREV WEEK';
      page.drawText(prevLbl, { x: 40, y: 664, size: 8.5, font: fontBold, color: inkMuted });
      addInternalLinkAnnotation(doc, page, weeklyPages[weekIdx - 1], 36, 652, 86, 28);
    }
    if (weekIdx < weekMondays.length - 1) {
      const nextLbl = 'NEXT WEEK >';
      const nw = fontBold.widthOfTextAtSize(nextLbl, 8.5);
      page.drawText(nextLbl, { x: 984 - nw, y: 664, size: 8.5, font: fontBold, color: inkMuted });
      addInternalLinkAnnotation(doc, page, weeklyPages[weekIdx + 1], 898, 652, 90, 28);
    }

    // Slot 0 (Row 0, Col 0): WEEKLY CHECKLIST (replacing open MEMO box)
    const chkX = gridLeft;
    const chkY = row1Top - cardH;
    page.drawRectangle({
      x: chkX,
      y: chkY,
      width: cardW,
      height: cardH,
      color: softFill,
      borderColor: borderLight,
      borderWidth: 0.85,
    });

    const chkHeader = 'C H E C K L I S T';
    const chkHeaderW = fontBold.widthOfTextAtSize(chkHeader, 12);
    page.drawText(chkHeader, {
      x: chkX + (cardW - chkHeaderW) / 2,
      y: chkY + cardH - 25,
      size: 12,
      font: fontBold,
      color: inkDark,
    });
    page.drawLine({
      start: { x: chkX + 12, y: chkY + cardH - 36 },
      end: { x: chkX + cardW - 12, y: chkY + cardH - 36 },
      thickness: 0.75,
      color: borderLight,
    });

    // 9 Checklist items with crisp vector checkboxes + ruled writing lines
    const checkCount = 9;
    const firstCheckY = chkY + cardH - 61;
    const checkPitch = 25.5;
    for (let c = 0; c < checkCount; c += 1) {
      const lineY = firstCheckY - c * checkPitch;
      page.drawRectangle({
        x: chkX + 14,
        y: lineY + 1.5,
        width: 9,
        height: 9,
        color: paperWhite,
        borderColor: inkMuted,
        borderWidth: 0.85,
      });
      page.drawLine({
        start: { x: chkX + 29, y: lineY },
        end: { x: chkX + cardW - 14, y: lineY },
        thickness: 0.55,
        color: borderLight,
      });
    }

    // Slots 1..7: MON, TUE, WED (top row cols 1..3), THU, FRI, SAT, SUN (bottom row cols 0..3)
    for (let dayIdx = 0; dayIdx < 7; dayIdx += 1) {
      const slotIdx = dayIdx + 1;
      const col = slotIdx % 4;
      const row = Math.floor(slotIdx / 4);
      const bx = gridLeft + col * (cardW + colGap);
      const by = (row === 0 ? row1Top : row2Top) - cardH;

      const dayMs = mondayMs + dayIdx * DAY_MS;
      const dateKey = formatUtcDateKey(dayMs);
      const mdStr = formatUtcMonthDay(dayMs);
      const wdName = WEEKDAY_MON_FIRST[dayIdx];
      const holidayName = KOREAN_HOLIDAYS_2027[dateKey];

      const isSunday = dayIdx === 6;
      const isSaturday = dayIdx === 5;
      const hdrColor =
        isSunday || holidayName ? holidayRed : isSaturday ? satBlue : inkDark;

      page.drawRectangle({
        x: bx,
        y: by,
        width: cardW,
        height: cardH,
        color: paperWhite,
        borderColor: borderLight,
        borderWidth: 0.8,
      });

      const dayHdrText = `${mdStr} / ${wdName}`;
      const dayHdrSize = 12.5;
      const dayHdrY = by + cardH - 25;

      if (holidayName) {
        page.drawText(dayHdrText, {
          x: bx + 14,
          y: dayHdrY,
          size: dayHdrSize,
          font: fontBold,
          color: hdrColor,
        });
        const hdrTextW = fontBold.widthOfTextAtSize(dayHdrText, dayHdrSize);
        drawKoreanVectorText(page, holidayName, {
          x: bx + cardW - 14,
          y: dayHdrY + 0.5,
          size: 8.5,
          color: holidayRed,
          align: 'right',
          maxWidth: Math.max(40, cardW - 28 - hdrTextW - 8),
        });
      } else {
        const dayHdrW = fontBold.widthOfTextAtSize(dayHdrText, dayHdrSize);
        page.drawText(dayHdrText, {
          x: bx + (cardW - dayHdrW) / 2,
          y: dayHdrY,
          size: dayHdrSize,
          font: fontBold,
          color: hdrColor,
        });
      }

      page.drawLine({
        start: { x: bx + 12, y: by + cardH - 36 },
        end: { x: bx + cardW - 12, y: by + cardH - 36 },
        thickness: 0.75,
        color: borderLight,
      });

      // 8 daily writing lines
      const lineCount = 8;
      const firstLineY = by + cardH - 64;
      const linePitch = 28.5;
      for (let l = 0; l < lineCount; l += 1) {
        const ly = firstLineY - l * linePitch;
        page.drawLine({
          start: { x: bx + 12, y: ly },
          end: { x: bx + cardW - 12, y: ly },
          thickness: 0.5,
          color: gridLight,
        });
      }
    }
  });

  // =========================================================================
  // PAGES 69-71: 3 GRID MEMO PAGES
  // =========================================================================
  memoPages.forEach((page, mIdx) => {
    drawChrome(page, 13);

    const memoTitle = `M E M O  0${mIdx + 1}`;
    page.drawText(memoTitle, {
      x: 40,
      y: 690,
      size: 13,
      font: fontBold,
      color: inkDark,
    });

    // Sub-page quick pills (1, 2, 3)
    for (let j = 0; j < memoPages.length; j += 1) {
      const px = 918 + j * 24;
      const py = 685;
      const active = j === mIdx;
      page.drawRectangle({
        x: px,
        y: py,
        width: 20,
        height: 20,
        color: active ? inkDark : softFill,
        borderColor: borderLight,
        borderWidth: 0.65,
      });
      page.drawText(String(j + 1), {
        x: px + 7.5,
        y: py + 6.5,
        size: 8.5,
        font: fontBold,
        color: active ? paperWhite : inkMuted,
      });
      addInternalLinkAnnotation(doc, page, memoPages[j], px, py, 20, 20);
    }

    const boxLeft = 40;
    const boxBottom = 34;
    const boxW = 944;
    const boxH = 640; // top = 674
    page.drawRectangle({
      x: boxLeft,
      y: boxBottom,
      width: boxW,
      height: boxH,
      color: paperWhite,
      borderColor: borderLight,
      borderWidth: 0.85,
    });

    const step = 18;
    for (let gx = boxLeft + step; gx < boxLeft + boxW; gx += step) {
      page.drawLine({
        start: { x: gx, y: boxBottom },
        end: { x: gx, y: boxBottom + boxH },
        thickness: 0.4,
        color: gridLight,
      });
    }
    for (let gy = boxBottom + step; gy < boxBottom + boxH; gy += step) {
      page.drawLine({
        start: { x: boxLeft, y: gy },
        end: { x: boxLeft + boxW, y: gy },
        thickness: 0.4,
        color: gridLight,
      });
    }
  });

  const pdfBytes = await doc.save();
  const refKey = formatLocalDateKey(referenceDate);
  const dailyPageNumber = dateMapByPdfPage[refKey] ?? 1;

  return {
    pdfBytes,
    dailyPageNumber,
    dateMapByPdfPage,
    pageCount: doc.getPageCount(),
  };
}
