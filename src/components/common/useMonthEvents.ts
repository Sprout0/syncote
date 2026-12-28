import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  fetchMonthEvents,
  getCalendarAccount,
  getCalendarVersion,
  loadCachedMonthEvents,
  monthReadDelay,
  subscribeMonthEvents,
} from '../../sync/calendarClient.ts';
import type { CalendarEventItem } from '../../types/schema.ts';
import { getMonthGridRange, groupEventsByDate, type MonthKey } from '../../utils/calendarGrid.ts';

/** Changes with the Google account. As a `key` it drops the events a calendar holds */
export const useCalendarAccount = (): number => useSyncExternalStore(subscribeMonthEvents, getCalendarAccount);

export interface MonthEventsState {
  eventsByDate: Record<string, CalendarEventItem[]>;
  loading: boolean;
  error: string | null;
  fromCache: boolean;
}

/**
 * Google Calendar events for the whole visible month grid (6 weeks).
 * Shows the cached copy at once (works offline), then refreshes from Google.
 */
export function useMonthEvents(
  monthKey: MonthKey,
  refreshTick = 0,
  active = true,
): MonthEventsState {
  const googleConnected = useAppStore((s) => s.googleConnected);
  const googleSessionExpired = useAppStore((s) => s.googleSessionExpired);
  const getValidGoogleToken = useAppStore((s) => s.getValidGoogleToken);
  const enabled = active && googleConnected && !googleSessionExpired;

  const [live, setLive] = useState<{ monthKey: MonthKey; events: CalendarEventItem[] } | null>(
    null,
  );
  const [loadingKey, setLoadingKey] = useState<MonthKey | null>(null);
  const [errorState, setErrorState] = useState<{ monthKey: MonthKey; message: string } | null>(
    null,
  );

  const cached = useMemo(
    // refreshTick re-reads the cache after an event is added / deleted
    () => (active && refreshTick >= 0 ? loadCachedMonthEvents(monthKey) : null),
    [monthKey, refreshTick, active],
  );

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const run = async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      setLoadingKey(monthKey);
      try {
        const events = await fetchMonthEvents(monthKey, () => getValidGoogleToken({ interactive: false }));
        if (cancelled) return;
        if (!events) {
          setErrorState({ monthKey, message: 'Google 인증 세션이 만료되었습니다.' });
          return;
        }
        setLive({ monthKey, events });
        setErrorState(null);
      } catch (err) {
        if (cancelled) return;
        setErrorState({
          monthKey,
          message: err instanceof Error ? err.message : '일정을 불러오지 못했습니다.',
        });
      } finally {
        if (!cancelled) setLoadingKey((curr) => (curr === monthKey ? null : curr));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [enabled, monthKey, refreshTick, getValidGoogleToken]);

  const hasLive = live?.monthKey === monthKey;
  const liveEvents = hasLive ? live.events : null;
  const eventsByDate = useMemo(() => {
    const { startKey, endKeyExclusive } = getMonthGridRange(monthKey);
    return groupEventsByDate(liveEvents ?? cached ?? [], startKey, endKeyExclusive);
  }, [liveEvents, cached, monthKey]);

  return {
    eventsByDate,
    loading: enabled && loadingKey === monthKey,
    error: errorState?.monthKey === monthKey ? errorState.message : null,
    fromCache: !hasLive && cached !== null,
  };
}

/** Skips months of pages that are only passed by */
const SETTLE_MS = 300;

/**
 * Events for a page of the diary, read only while the page is on the screen. Unlike an opened
 * calendar it reads a month at most every 5 minutes, and says nothing when that fails.
 */
export function useDiaryMonthEvents(monthKey: MonthKey, onScreen: boolean): Record<string, CalendarEventItem[]> {
  const connected = useAppStore((s) => s.googleConnected);
  const enabled = useAppStore((s) => s.googleConnected && !s.googleSessionExpired) && onScreen;
  const getValidGoogleToken = useAppStore((s) => s.getValidGoogleToken);
  const events = useSyncExternalStore(subscribeMonthEvents, () => loadCachedMonthEvents(monthKey));
  const version = useSyncExternalStore(subscribeMonthEvents, getCalendarVersion);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      if (cancelled || navigator.onLine === false || document.visibilityState === 'hidden') return;
      const delay = monthReadDelay(monthKey);
      if (delay === null) return;
      if (delay > 0) {
        timer = setTimeout(read, delay);
        return;
      }
      // A failure sets the delay until the next try
      fetchMonthEvents(monthKey, () => getValidGoogleToken({ interactive: false })).catch(read);
    };
    timer = setTimeout(read, SETTLE_MS);
    window.addEventListener('online', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener('online', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [enabled, monthKey, version, getValidGoogleToken]);

  return useMemo(() => {
    const { startKey, endKeyExclusive } = getMonthGridRange(monthKey);
    return groupEventsByDate((connected && events) || [], startKey, endKeyExclusive);
  }, [connected, events, monthKey]);
}
