import type { PaperTemplate } from '../types/schema.ts';

export const PAPER_BG = '#fcfbf8';
export const LINE_COLOR = '#cbd5e1';
export const ACCENT_LINE_COLOR = '#f1a7a7';
export const DOT_COLOR = '#94a3b8';

export function hexToRgbTuple(hex: string): [number, number, number] {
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
  /** Small previews: lines that can still be seen, thicker than they are on the page */
  legible = false,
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
  const thick = (min: number, size: number) => Math.max(legible ? min : 0, size * unit);

  if (template === 'lined') {
    const step = 24 * unit;
    const topMargin = 64 * unit;
    const marginX = 54 * unit;

    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = thick(0.75, 0.8);
    for (let y = topMargin; y <= heightPx - 36 * unit; y += step) {
      ctx.beginPath();
      ctx.moveTo(24 * unit, y);
      ctx.lineTo(widthPx - 24 * unit, y);
      ctx.stroke();
    }

    ctx.strokeStyle = ACCENT_LINE_COLOR;
    ctx.lineWidth = thick(1, 1.0);
    ctx.beginPath();
    ctx.moveTo(marginX, 24 * unit);
    ctx.lineTo(marginX, heightPx - 24 * unit);
    ctx.stroke();
  } else if (template === 'grid') {
    const step = 18 * unit;
    const margin = 24 * unit;
    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = thick(0.5, 0.65);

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
    const radius = thick(0.8, 1.05);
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
    ctx.lineWidth = thick(1.2, 1.2);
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
    ctx.lineWidth = thick(0.65, 0.7);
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
