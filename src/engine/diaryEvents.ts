import { formatEventTimeLabel } from '../sync/calendarClient.ts';
import type { CalendarEventItem } from '../types/schema.ts';
import { getTodayDateKey } from '../utils/pageOps.ts';

export interface DiaryEventLine {
  text: string;
  /** '+N': events that did not fit */
  more?: boolean;
}

/** The lines written on a diary for one date: at most `maxLines`, the last one '+N' if needed */
export function diaryEventLines(events: CalendarEventItem[], dateKey: string, maxLines: number): DiaryEventLine[] {
  const shown = events.length > maxLines ? events.slice(0, maxLines - 1) : events;
  const lines: DiaryEventLine[] = shown.map((ev) => {
    const startsHere = !ev.allDay && getTodayDateKey(new Date(ev.start)) === dateKey;
    return { text: startsHere ? `${formatEventTimeLabel(ev)} ${ev.summary}` : ev.summary };
  });
  if (shown.length < events.length) lines.push({ text: `+${events.length - shown.length}`, more: true });
  return lines;
}
