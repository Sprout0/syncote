import type { CalendarEventItem, TextChecklistItem } from '../types/schema.ts';
import { createId } from '../utils/pageOps.ts';
import { channelStorageKey } from '../utils/appChannel.ts';

const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const CALENDAR_CACHE_KEY = channelStorageKey('syncote_cal_cache_v1');
const MAX_CACHED_DATES = 30;
const CALENDAR_MONTH_CACHE_KEY = channelStorageKey('syncote_cal_month_cache_v1');
const MAX_CACHED_MONTHS = 6;

interface GoogleCalendarApiEvent {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  status?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

function addOneDayDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const next = new Date(y, m - 1, d + 1);
  const ny = next.getFullYear();
  const nm = String(next.getMonth() + 1).padStart(2, '0');
  const nd = String(next.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

function getLocalDayRangeIso(dateKey: string): { timeMin: string; timeMax: string } {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) {
    const now = new Date();
    const s = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const e = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return { timeMin: s.toISOString(), timeMax: e.toISOString() };
  }
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = new Date(y, m - 1, d, 23, 59, 59, 999);
  return { timeMin: start.toISOString(), timeMax: end.toISOString() };
}

function mapRawEvent(raw: GoogleCalendarApiEvent, fallbackDate: string): CalendarEventItem | null {
  if (!raw.id || raw.status === 'cancelled') return null;
  const allDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  return {
    id: raw.id,
    summary: raw.summary?.trim() || '(제목 없음)',
    description: raw.description,
    location: raw.location,
    start: raw.start?.dateTime || raw.start?.date || fallbackDate,
    end: raw.end?.dateTime || raw.end?.date || fallbackDate,
    allDay,
    htmlLink: raw.htmlLink,
  };
}

export function sortCalendarEvents(events: CalendarEventItem[]): CalendarEventItem[] {
  return events.slice().sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return a.start.localeCompare(b.start);
  });
}

export function loadCachedCalendarEvents(dateKey: string): CalendarEventItem[] | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CALENDAR_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, CalendarEventItem[]>;
    return Array.isArray(map[dateKey]) ? map[dateKey] : null;
  } catch {
    return null;
  }
}

export function saveCachedCalendarEvents(
  dateKey: string,
  events: CalendarEventItem[],
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(CALENDAR_CACHE_KEY);
    const map: Record<string, CalendarEventItem[]> = raw
      ? (JSON.parse(raw) as Record<string, CalendarEventItem[]>)
      : {};
    map[dateKey] = events;
    const keys = Object.keys(map).sort();
    while (keys.length > MAX_CACHED_DATES) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
    localStorage.setItem(CALENDAR_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage limits
  }
}

export function clearCachedCalendarEvents(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(CALENDAR_CACHE_KEY);
    localStorage.removeItem(CALENDAR_MONTH_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function localMidnightIso(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).toISOString();
}

/** Events overlapping [startKey, endKeyExclusive) in local time; follows pagination */
export async function listCalendarEventsForRange(
  accessToken: string,
  startKey: string,
  endKeyExclusive: string,
): Promise<CalendarEventItem[]> {
  const collected: CalendarEventItem[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const qs = new URLSearchParams({
      timeMin: localMidnightIso(startKey),
      timeMax: localMidnightIso(endKeyExclusive),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
    });
    if (pageToken) qs.set('pageToken', pageToken);
    const res = await fetch(`${CALENDAR_API_BASE}?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const err = new Error(`Google Calendar 조회 실패 (HTTP ${res.status})`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }
    const data = (await res.json()) as {
      items?: GoogleCalendarApiEvent[];
      nextPageToken?: string;
    };
    for (const item of Array.isArray(data.items) ? data.items : []) {
      const mapped = mapRawEvent(item, startKey);
      if (mapped) collected.push(mapped);
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return sortCalendarEvents(collected);
}

interface MonthCacheEntry {
  fetchedAt: number;
  events: CalendarEventItem[];
}

export function loadCachedMonthEvents(monthKey: string): CalendarEventItem[] | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CALENDAR_MONTH_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, MonthCacheEntry>;
    const entry = map[monthKey];
    return entry && Array.isArray(entry.events) ? entry.events : null;
  } catch {
    return null;
  }
}

export function saveCachedMonthEvents(monthKey: string, events: CalendarEventItem[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(CALENDAR_MONTH_CACHE_KEY);
    const map: Record<string, MonthCacheEntry> = raw
      ? (JSON.parse(raw) as Record<string, MonthCacheEntry>)
      : {};
    map[monthKey] = { fetchedAt: Date.now(), events };
    const keys = Object.keys(map).sort((a, b) => map[a].fetchedAt - map[b].fetchedAt);
    while (keys.length > MAX_CACHED_MONTHS) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
    localStorage.setItem(CALENDAR_MONTH_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage limits
  }
}

export async function listCalendarEventsForDate(
  accessToken: string,
  dateKey: string,
): Promise<CalendarEventItem[]> {
  const { timeMin, timeMax } = getLocalDayRangeIso(dateKey);
  const qs = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '50',
  });

  const res = await fetch(`${CALENDAR_API_BASE}?${qs.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    const err = new Error(`Google Calendar 조회 실패 (HTTP ${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }

  const data = (await res.json()) as { items?: GoogleCalendarApiEvent[] };
  const mapped = (Array.isArray(data.items) ? data.items : [])
    .map((item) => mapRawEvent(item, dateKey))
    .filter((item): item is CalendarEventItem => item !== null);

  const sorted = sortCalendarEvents(mapped);
  saveCachedCalendarEvents(dateKey, sorted);
  return sorted;
}

export async function createCalendarEvent(
  accessToken: string,
  input: {
    dateKey: string;
    summary: string;
    allDay: boolean;
    startTime?: string;
    endTime?: string;
    description?: string;
  },
): Promise<CalendarEventItem> {
  const trimmedTitle = input.summary.trim() || '새 일정';
  const [y, m, d] = input.dateKey.split('-').map(Number);
  const tz =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul'
      : 'Asia/Seoul';

  let body: Record<string, unknown>;
  if (input.allDay) {
    body = {
      summary: trimmedTitle,
      description: input.description?.trim() || undefined,
      start: { date: input.dateKey },
      end: { date: addOneDayDateKey(input.dateKey) },
    };
  } else {
    const [sh, sm] = (input.startTime || '09:00').split(':').map(Number);
    const [eh, em] = (input.endTime || '10:00').split(':').map(Number);
    const startDate = new Date(y, m - 1, d, sh || 0, sm || 0, 0, 0);
    let endDate = new Date(y, m - 1, d, eh || 0, em || 0, 0, 0);
    if (endDate.getTime() <= startDate.getTime()) {
      endDate = new Date(startDate.getTime() + 60 * 60 * 1000);
    }
    body = {
      summary: trimmedTitle,
      description: input.description?.trim() || undefined,
      start: { dateTime: startDate.toISOString(), timeZone: tz },
      end: { dateTime: endDate.toISOString(), timeZone: tz },
    };
  }

  const res = await fetch(CALENDAR_API_BASE, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error(`일정 생성 실패 (HTTP ${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }

  const raw = (await res.json()) as GoogleCalendarApiEvent;
  const created = mapRawEvent(raw, input.dateKey);
  if (!created) {
    throw new Error('생성된 일정을 해석할 수 없습니다.');
  }
  return created;
}

export async function deleteCalendarEvent(
  accessToken: string,
  eventId: string,
): Promise<void> {
  const res = await fetch(
    `${CALENDAR_API_BASE}/${encodeURIComponent(eventId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (res.status === 404 || res.status === 410) return;
  if (!res.ok) {
    const err = new Error(`일정 삭제 실패 (HTTP ${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
}

export function formatEventTimeLabel(event: CalendarEventItem): string {
  if (event.allDay) return '종일';
  const dt = new Date(event.start);
  if (Number.isNaN(dt.getTime())) return '';
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function buildCalendarChecklistItems(
  events: CalendarEventItem[],
): TextChecklistItem[] {
  return events.map((ev) => {
    const label = formatEventTimeLabel(ev);
    const prefix = label ? `[${label}] ` : '';
    return {
      id: createId('chk'),
      text: `${prefix}${ev.summary}`,
      checked: false,
    };
  });
}
