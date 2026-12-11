import type { PDFPage } from 'pdf-lib';
import { rgb } from 'pdf-lib';
import type { PaperTemplate } from '../types/schema.ts';

const PAPER_BG = '#fcfbf8';
const LINE_COLOR = '#cbd5e1';
const ACCENT_LINE_COLOR = '#f1a7a7';
const DOT_COLOR = '#94a3b8';

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.98,
    Number.isFinite(g) ? g : 0.98,
    Number.isFinite(b) ? b : 0.97,
  ];
}

export function renderPaperTemplateToCanvas(
  ctx: CanvasRenderingContext2D,
  template: PaperTemplate,
  widthPx: number,
  heightPx: number,
  paperColor: string = PAPER_BG,
): void {
  ctx.save();
  ctx.fillStyle = paperColor;
  ctx.fillRect(0, 0, widthPx, heightPx);

  if (template === 'blank') {
    ctx.restore();
    return;
  }

  // Scale spacing relative to A4 ~595pt reference width
  const unit = widthPx / 595.28;

  if (template === 'lined') {
    const step = 24 * unit;
    const topMargin = 64 * unit;
    const marginX = 54 * unit;

    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = Math.max(0.75, 0.8 * unit);
    for (let y = topMargin; y <= heightPx - 36 * unit; y += step) {
      ctx.beginPath();
      ctx.moveTo(24 * unit, y);
      ctx.lineTo(widthPx - 24 * unit, y);
      ctx.stroke();
    }

    ctx.strokeStyle = ACCENT_LINE_COLOR;
    ctx.lineWidth = Math.max(1, 1.0 * unit);
    ctx.beginPath();
    ctx.moveTo(marginX, 24 * unit);
    ctx.lineTo(marginX, heightPx - 24 * unit);
    ctx.stroke();
  } else if (template === 'grid') {
    const step = 18 * unit;
    const margin = 24 * unit;
    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = Math.max(0.5, 0.65 * unit);

    for (let x = margin; x <= widthPx - margin + 0.5; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, margin);
      ctx.lineTo(x, heightPx - margin);
      ctx.stroke();
    }
    for (let y = margin; y <= heightPx - margin + 0.5; y += step) {
      ctx.beginPath();
      ctx.moveTo(margin, y);
      ctx.lineTo(widthPx - margin, y);
      ctx.stroke();
    }
  } else if (template === 'dot') {
    const step = 18 * unit;
    const margin = 28 * unit;
    const radius = Math.max(0.8, 1.05 * unit);
    ctx.fillStyle = DOT_COLOR;

    for (let y = margin; y <= heightPx - margin + 0.5; y += step) {
      for (let x = margin; x <= widthPx - margin + 0.5; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (template === 'cornell') {
    const margin = 28 * unit;
    const headerY = heightPx - 88 * unit;
    const cueX = widthPx * 0.3;
    const summaryY = 128 * unit;
    const topLineY = heightPx - headerY; // converted below for top-down canvas
    const bottomSummaryY = heightPx - summaryY;

    // Header separator
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = Math.max(1.2, 1.2 * unit);
    ctx.beginPath();
    ctx.moveTo(margin, topLineY);
    ctx.lineTo(widthPx - margin, topLineY);
    ctx.stroke();

    // Summary separator
    ctx.beginPath();
    ctx.moveTo(margin, bottomSummaryY);
    ctx.lineTo(widthPx - margin, bottomSummaryY);
    ctx.stroke();

    // Cue column vertical divider
    ctx.beginPath();
    ctx.moveTo(cueX, topLineY);
    ctx.lineTo(cueX, bottomSummaryY);
    ctx.stroke();

    // Horizontal notes lines in main section
    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = Math.max(0.65, 0.7 * unit);
    const step = 22 * unit;
    for (let y = topLineY + step; y < bottomSummaryY - 6 * unit; y += step) {
      ctx.beginPath();
      ctx.moveTo(cueX + 8 * unit, y);
      ctx.lineTo(widthPx - margin, y);
      ctx.stroke();
    }
  }

  ctx.restore();
}

export function drawPaperTemplateToPdfPage(
  page: PDFPage,
  template: PaperTemplate,
  widthPt: number,
  heightPt: number,
  paperColor: string = PAPER_BG,
): void {
  const [br, bg, bb] = hexToRgbTuple(paperColor);
  page.drawRectangle({
    x: 0,
    y: 0,
    width: widthPt,
    height: heightPt,
    color: rgb(br, bg, bb),
  });

  if (template === 'blank') return;

  const [lr, lg, lb] = hexToRgbTuple(LINE_COLOR);
  const [ar, ag, ab] = hexToRgbTuple(ACCENT_LINE_COLOR);
  const [dr, dg, db] = hexToRgbTuple(DOT_COLOR);

  if (template === 'lined') {
    const step = 24;
    const topMargin = 64;
    const marginX = 54;
    for (let yDown = topMargin; yDown <= heightPt - 36; yDown += step) {
      const yPdf = heightPt - yDown;
      page.drawLine({
        start: { x: 24, y: yPdf },
        end: { x: widthPt - 24, y: yPdf },
        thickness: 0.75,
        color: rgb(lr, lg, lb),
      });
    }
    page.drawLine({
      start: { x: marginX, y: 24 },
      end: { x: marginX, y: heightPt - 24 },
      thickness: 0.9,
      color: rgb(ar, ag, ab),
    });
  } else if (template === 'grid') {
    const step = 18;
    const margin = 24;
    for (let x = margin; x <= widthPt - margin + 0.5; x += step) {
      page.drawLine({
        start: { x, y: margin },
        end: { x, y: heightPt - margin },
        thickness: 0.6,
        color: rgb(lr, lg, lb),
      });
    }
    for (let y = margin; y <= heightPt - margin + 0.5; y += step) {
      page.drawLine({
        start: { x: margin, y },
        end: { x: widthPt - margin, y },
        thickness: 0.6,
        color: rgb(lr, lg, lb),
      });
    }
  } else if (template === 'dot') {
    const step = 18;
    const margin = 28;
    for (let yDown = margin; yDown <= heightPt - margin + 0.5; yDown += step) {
      const yPdf = heightPt - yDown;
      for (let x = margin; x <= widthPt - margin + 0.5; x += step) {
        page.drawCircle({
          x,
          y: yPdf,
          size: 0.95,
          color: rgb(dr, dg, db),
        });
      }
    }
  } else if (template === 'cornell') {
    const margin = 28;
    const topLinePdfY = heightPt - 88;
    const summaryPdfY = 128;
    const cueX = widthPt * 0.3;

    page.drawLine({
      start: { x: margin, y: topLinePdfY },
      end: { x: widthPt - margin, y: topLinePdfY },
      thickness: 1.1,
      color: rgb(dr, dg, db),
    });
    page.drawLine({
      start: { x: margin, y: summaryPdfY },
      end: { x: widthPt - margin, y: summaryPdfY },
      thickness: 1.1,
      color: rgb(dr, dg, db),
    });
    page.drawLine({
      start: { x: cueX, y: summaryPdfY },
      end: { x: cueX, y: topLinePdfY },
      thickness: 1.1,
      color: rgb(dr, dg, db),
    });

    const step = 22;
    for (let yPdf = topLinePdfY - step; yPdf > summaryPdfY + 6; yPdf -= step) {
      page.drawLine({
        start: { x: cueX + 8, y: yPdf },
        end: { x: widthPt - margin, y: yPdf },
        thickness: 0.65,
        color: rgb(lr, lg, lb),
      });
    }
  }
}
