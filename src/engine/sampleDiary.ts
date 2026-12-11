import { PDFArray, PDFDocument, PDFName, PDFPage, StandardFonts, rgb } from 'pdf-lib';

export interface SampleDiaryPdfResult {
  pdfBytes: Uint8Array;
  /** 1-based page number recommended for Today's Daily view */
  dailyPageNumber: number;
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
  doc.setTitle('Syncote 2026 Digital Diary');
  doc.setAuthor('Syncote');

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const W = 595.28;
  const H = 841.89;

  const pCover = doc.addPage([W, H]);
  const pMonthly = doc.addPage([W, H]);
  const pWeekly = doc.addPage([W, H]);
  const pDaily = doc.addPage([W, H]);
  const pNotes = doc.addPage([W, H]);

  const allPages = [pCover, pMonthly, pWeekly, pDaily, pNotes];
  const tabDefs = [
    { label: 'COVER', page: pCover },
    { label: 'MONTHLY', page: pMonthly },
    { label: 'WEEKLY', page: pWeekly },
    { label: 'DAILY', page: pDaily },
    { label: 'NOTES', page: pNotes },
  ];

  const paperBg = rgb(0.985, 0.982, 0.968);
  const slate900 = rgb(0.09, 0.13, 0.2);
  const slate600 = rgb(0.36, 0.42, 0.5);
  const accentBlue = rgb(0.18, 0.36, 0.62);
  const lineGray = rgb(0.84, 0.86, 0.89);
  const cardBg = rgb(0.95, 0.96, 0.98);

  const drawTopTabs = (page: PDFPage, activeIdx: number) => {
    const startX = 36;
    const tabW = 98;
    const gap = 8;
    const tabH = 26;
    const tabY = H - 50;

    tabDefs.forEach((tab, idx) => {
      const tx = startX + idx * (tabW + gap);
      const isActive = idx === activeIdx;
      page.drawRectangle({
        x: tx,
        y: tabY,
        width: tabW,
        height: tabH,
        color: isActive ? accentBlue : cardBg,
        borderColor: isActive ? accentBlue : lineGray,
        borderWidth: 1,
      });
      page.drawText(tab.label, {
        x: tx + 18,
        y: tabY + 8,
        size: 10,
        font: fontBold,
        color: isActive ? rgb(1, 1, 1) : slate600,
      });
      addInternalLinkAnnotation(doc, page, tab.page, tx, tabY, tabW, tabH);
    });

    page.drawLine({
      start: { x: 36, y: tabY - 12 },
      end: { x: W - 36, y: tabY - 12 },
      thickness: 1,
      color: lineGray,
    });
  };

  // Page 1: Cover
  pCover.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(0.14, 0.2, 0.3) });
  pCover.drawRectangle({ x: 38, y: 38, width: W - 76, height: H - 76, borderColor: rgb(0.32, 0.44, 0.62), borderWidth: 1.5 });
  pCover.drawText('SYNCOTE DIGITAL DIARY', {
    x: 72,
    y: H - 180,
    size: 13,
    font: fontBold,
    color: rgb(0.58, 0.74, 0.94),
  });
  pCover.drawText(String(referenceDate.getFullYear()), {
    x: 72,
    y: H - 255,
    size: 64,
    font: fontBold,
    color: rgb(0.97, 0.98, 1),
  });
  pCover.drawText('Hyperlinked Planner & Notebook', {
    x: 72,
    y: H - 295,
    size: 18,
    font: fontRegular,
    color: rgb(0.8, 0.85, 0.92),
  });

  const coverButtons = [
    { label: 'OPEN MONTHLY PLANNER  ->', target: pMonthly, y: 400 },
    { label: 'OPEN WEEKLY PLANNER   ->', target: pWeekly, y: 344 },
    { label: 'OPEN TODAY DAILY PAGE ->', target: pDaily, y: 288 },
    { label: 'OPEN FREE DOT NOTES   ->', target: pNotes, y: 232 },
  ];
  coverButtons.forEach((btn) => {
    pCover.drawRectangle({
      x: 72,
      y: btn.y,
      width: 280,
      height: 40,
      color: rgb(0.2, 0.29, 0.42),
      borderColor: rgb(0.38, 0.52, 0.72),
      borderWidth: 1,
    });
    pCover.drawText(btn.label, {
      x: 92,
      y: btn.y + 14,
      size: 11,
      font: fontBold,
      color: rgb(0.96, 0.98, 1),
    });
    addInternalLinkAnnotation(doc, pCover, btn.target, 72, btn.y, 280, 40);
  });

  pCover.drawText('Tip: Tap links in Read-Only mode, or Long-Press links while Writing.', {
    x: 72,
    y: 92,
    size: 10,
    font: fontRegular,
    color: rgb(0.68, 0.75, 0.85),
  });

  // Base paper background & top tabs for pages 2..5
  for (let i = 1; i < allPages.length; i += 1) {
    allPages[i].drawRectangle({ x: 0, y: 0, width: W, height: H, color: paperBg });
    drawTopTabs(allPages[i], i);
  }

  // Page 2: Monthly Overview
  const monthNames = [
    'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
    'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
  ];
  const year = referenceDate.getFullYear();
  const monthIdx = referenceDate.getMonth();
  pMonthly.drawText(`${monthNames[monthIdx]} ${year}`, {
    x: 36,
    y: H - 102,
    size: 22,
    font: fontBold,
    color: slate900,
  });
  pMonthly.drawText('Tap any day cell to jump to Daily Planner', {
    x: 36,
    y: H - 122,
    size: 10,
    font: fontRegular,
    color: slate600,
  });

  const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const gridLeft = 36;
  const cellW = (W - 72) / 7;
  const gridTop = H - 155;
  const cellH = 92;

  weekdays.forEach((wd, col) => {
    pMonthly.drawText(wd, {
      x: gridLeft + col * cellW + 8,
      y: gridTop + 10,
      size: 9,
      font: fontBold,
      color: slate600,
    });
  });

  const firstDayOfWeek = new Date(year, monthIdx, 1).getDay();
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
  const todayDay = referenceDate.getDate();

  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 7; col += 1) {
      const cellIdx = row * 7 + col;
      const dayNum = cellIdx - firstDayOfWeek + 1;
      const cx = gridLeft + col * cellW;
      const cy = gridTop - (row + 1) * cellH;
      const isToday = dayNum === todayDay;

      pMonthly.drawRectangle({
        x: cx,
        y: cy,
        width: cellW,
        height: cellH,
        color: isToday ? rgb(0.92, 0.95, 1) : rgb(1, 1, 1),
        borderColor: isToday ? accentBlue : lineGray,
        borderWidth: isToday ? 1.4 : 0.7,
      });

      if (dayNum >= 1 && dayNum <= daysInMonth) {
        pMonthly.drawText(String(dayNum), {
          x: cx + 7,
          y: cy + cellH - 16,
          size: 10,
          font: isToday ? fontBold : fontRegular,
          color: isToday ? accentBlue : slate900,
        });
        addInternalLinkAnnotation(doc, pMonthly, pDaily, cx, cy, cellW, cellH);
      }
    }
  }

  // Page 3: Weekly Planner
  pWeekly.drawText('WEEKLY PLANNER', {
    x: 36,
    y: H - 102,
    size: 22,
    font: fontBold,
    color: slate900,
  });
  const weekLabels = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT / SUN', 'WEEKLY GOALS'];
  const colW = (W - 90) / 2;
  const boxH = 152;
  weekLabels.forEach((lbl, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const bx = 36 + col * (colW + 18);
    const by = H - 135 - (row + 1) * (boxH + 14);
    pWeekly.drawRectangle({
      x: bx,
      y: by,
      width: idx === 6 ? W - 72 : colW,
      height: boxH,
      color: rgb(1, 1, 1),
      borderColor: lineGray,
      borderWidth: 0.9,
    });
    pWeekly.drawText(lbl, {
      x: bx + 12,
      y: by + boxH - 22,
      size: 10,
      font: fontBold,
      color: accentBlue,
    });
    for (let l = 1; l <= 4; l += 1) {
      const ly = by + boxH - 28 - l * 26;
      pWeekly.drawLine({
        start: { x: bx + 12, y: ly },
        end: { x: bx + (idx === 6 ? W - 84 : colW - 12), y: ly },
        thickness: 0.6,
        color: lineGray,
      });
    }
    if (idx < 6) {
      addInternalLinkAnnotation(doc, pWeekly, pDaily, bx, by + boxH - 30, 90, 26);
    }
  });

  // Page 4: Daily Planner
  const dateLabel = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(todayDay).padStart(2, '0')}`;
  pDaily.drawText('DAILY PLANNER', {
    x: 36,
    y: H - 102,
    size: 22,
    font: fontBold,
    color: slate900,
  });
  pDaily.drawText(`DATE: ${dateLabel}`, {
    x: W - 165,
    y: H - 100,
    size: 12,
    font: fontBold,
    color: accentBlue,
  });

  // Left: Hourly Schedule
  pDaily.drawRectangle({
    x: 36,
    y: 64,
    width: 248,
    height: H - 200,
    color: rgb(1, 1, 1),
    borderColor: lineGray,
    borderWidth: 0.9,
  });
  pDaily.drawText('TIMEBLOCK SCHEDULE', {
    x: 48,
    y: H - 158,
    size: 10,
    font: fontBold,
    color: accentBlue,
  });
  for (let hour = 7; hour <= 22; hour += 1) {
    const idx = hour - 7;
    const ly = H - 186 - idx * 36;
    pDaily.drawText(`${String(hour).padStart(2, '0')}:00`, {
      x: 48,
      y: ly + 6,
      size: 8.5,
      font: fontRegular,
      color: slate600,
    });
    pDaily.drawLine({
      start: { x: 88, y: ly },
      end: { x: 272, y: ly },
      thickness: 0.6,
      color: lineGray,
    });
  }

  // Right Top: Priorities
  pDaily.drawRectangle({
    x: 302,
    y: H - 350,
    width: W - 338,
    height: 214,
    color: rgb(1, 1, 1),
    borderColor: lineGray,
    borderWidth: 0.9,
  });
  pDaily.drawText('TOP PRIORITIES & HABITS', {
    x: 316,
    y: H - 158,
    size: 10,
    font: fontBold,
    color: accentBlue,
  });
  for (let i = 0; i < 5; i += 1) {
    const cy = H - 196 - i * 32;
    pDaily.drawRectangle({
      x: 316,
      y: cy,
      width: 12,
      height: 12,
      borderColor: accentBlue,
      borderWidth: 1,
    });
    pDaily.drawLine({
      start: { x: 336, y: cy + 1 },
      end: { x: W - 52, y: cy + 1 },
      thickness: 0.6,
      color: lineGray,
    });
  }

  // Right Bottom: Daily Memo
  pDaily.drawRectangle({
    x: 302,
    y: 64,
    width: W - 338,
    height: H - 434,
    color: rgb(1, 1, 1),
    borderColor: lineGray,
    borderWidth: 0.9,
  });
  pDaily.drawText('DAILY NOTES & REFLECTION', {
    x: 316,
    y: H - 392,
    size: 10,
    font: fontBold,
    color: accentBlue,
  });
  for (let ly = H - 424; ly >= 86; ly -= 24) {
    pDaily.drawLine({
      start: { x: 316, y: ly },
      end: { x: W - 52, y: ly },
      thickness: 0.6,
      color: lineGray,
    });
  }

  // Page 5: Dot Grid Notes
  pNotes.drawText('FREE DOT NOTES', {
    x: 36,
    y: H - 102,
    size: 22,
    font: fontBold,
    color: slate900,
  });
  const dotColor = rgb(0.68, 0.72, 0.78);
  for (let y = 60; y <= H - 140; y += 18) {
    for (let x = 40; x <= W - 40; x += 18) {
      pNotes.drawCircle({ x, y, size: 0.9, color: dotColor });
    }
  }

  const pdfBytes = await doc.save();
  return {
    pdfBytes,
    dailyPageNumber: 4,
  };
}
