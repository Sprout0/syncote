const DAY_MS = 86_400_000;

/**
 * The diary dates of each page in words: "1월 4일 – 10일" for days in a row,
 * "1월 4일 외 2일" for days apart. Pages without a date are left out.
 */
export function pageDateLabels(dateMap: Record<string, string>): Record<string, string> {
  const byPage: Record<string, string[]> = {};
  for (const [date, pageId] of Object.entries(dateMap)) (byPage[pageId] ??= []).push(date);

  const labels: Record<string, string> = {};
  for (const [pageId, dates] of Object.entries(byPage)) {
    dates.sort();
    const [first, last] = [dates[0], dates[dates.length - 1]];
    const [, m1, d1] = first.split('-').map(Number);
    const [, m2, d2] = last.split('-').map(Number);
    const start = `${m1}월 ${d1}일`;
    // Date-only strings are read as UTC: every day is 24 hours long
    const inARow = (Date.parse(last) - Date.parse(first)) / DAY_MS === dates.length - 1;
    if (dates.length === 1) labels[pageId] = start;
    else if (!inARow) labels[pageId] = `${start} 외 ${dates.length - 1}일`;
    else labels[pageId] = `${start} – ${m1 === m2 ? '' : `${m2}월 `}${d2}일`;
  }
  return labels;
}
