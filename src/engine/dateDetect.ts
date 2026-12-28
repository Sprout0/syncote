import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import type { PageRef } from '../types/schema.ts';

const EN_MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatValidDate(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(year, month - 1, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseDateFromText(
  text: string,
  fallbackYear: number = new Date().getFullYear(),
): string | null {
  if (!text) return null;

  // 1. YYYY-MM-DD or YYYY.MM.DD or YYYY/MM/DD
  const isoMatch = text.match(/\b(20\d{2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\b/);
  if (isoMatch) {
    const res = formatValidDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    if (res) return res;
  }

  // 2. Korean: 2026년 12월 11일 or 12월 11일
  const koFull = text.match(/\b(20\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (koFull) {
    const res = formatValidDate(Number(koFull[1]), Number(koFull[2]), Number(koFull[3]));
    if (res) return res;
  }
  const koShort = text.match(/(?:^|\s)(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (koShort) {
    const res = formatValidDate(fallbackYear, Number(koShort[1]), Number(koShort[2]));
    if (res) return res;
  }

  // 3. English: December 11, 2026 / Dec 11 2026 / Dec 11
  const enFull = text.match(
    /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/i,
  );
  if (enFull) {
    const m = EN_MONTHS[enFull[1].toLowerCase()];
    const day = Number(enFull[2]);
    const year = enFull[3] ? Number(enFull[3]) : fallbackYear;
    if (m) {
      const res = formatValidDate(year, m, day);
      if (res) return res;
    }
  }

  // 4. Short numeric MM/DD or MM.DD
  const shortNum = text.match(/(?:^|\s)(\d{1,2})\s*[/.]\s*(\d{1,2})(?:\s|$)/);
  if (shortNum) {
    const res = formatValidDate(fallbackYear, Number(shortNum[1]), Number(shortNum[2]));
    if (res) return res;
  }

  return null;
}

export async function autoDetectPdfDates(
  docFor: (page: PageRef) => PDFDocumentProxy | null,
  pages: PageRef[],
  fallbackYear: number = new Date().getFullYear(),
): Promise<Record<string, string>> {
  const detected: Record<string, string> = {};

  for (const pageRef of pages) {
    const pdfDoc = docFor(pageRef);
    if (!pdfDoc || pageRef.sourceType !== 'pdf' || !pageRef.pdfPageNumber) continue;
    try {
      const page = await pdfDoc.getPage(pageRef.pdfPageNumber);
      const content = await page.getTextContent();
      const joined = content.items
        .map((it) => ('str' in it && typeof it.str === 'string' ? it.str : ''))
        .join(' ');
      const dateKey = parseDateFromText(joined, fallbackYear);
      if (dateKey && !detected[dateKey]) {
        detected[dateKey] = pageRef.pageId;
      }
    } catch {
      // Skip unreadable page text gracefully
    }
  }

  return detected;
}

export function buildSequentialDateMap(
  pages: PageRef[],
  startPageIndex: number,
  startDateKey: string,
  pagesPerDay = 1,
): Record<string, string> {
  const match = startDateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match || startPageIndex < 0 || startPageIndex >= pages.length) {
    return {};
  }
  const baseDate = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const step = Math.max(1, pagesPerDay);
  const out: Record<string, string> = {};

  let dayOffset = 0;
  for (let idx = startPageIndex; idx < pages.length; idx += step) {
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + dayOffset);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out[key] = pages[idx].pageId;
    dayOffset += 1;
  }

  return out;
}
