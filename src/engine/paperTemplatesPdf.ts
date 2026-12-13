import type { PDFPage } from 'pdf-lib';
import { rgb } from 'pdf-lib';
import type { PaperTemplate } from '../types/schema.ts';
import {
  ACCENT_LINE_COLOR,
  DOT_COLOR,
  LINE_COLOR,
  PAPER_BG,
  hexToRgbTuple,
} from './paperTemplates.ts';

// PDF (pdf-lib) half of the paper templates. Kept separate so the editor's canvas renderer
// does not pull pdf-lib into the initial bundle.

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
