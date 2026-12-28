import { useEffect, useMemo, useState } from 'react';
import { newTextSize } from '../../engine/textSize.ts';
import { calendarMoods } from '../../engine/tracker.ts';
import {
  CalendarDays,
  CalendarPlus,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  buildCalendarChecklistItems,
  createCalendarEvent,
  deleteCalendarEvent,
  formatEventTimeLabel,
  getCalendarAccount,
  listCalendarEventsForDate,
  markMonthEventsStale,
  loadCachedCalendarEvents,
  saveCachedCalendarEvents,
  sortCalendarEvents,
} from '../../sync/calendarClient.ts';
import type { CalendarEventItem, NotebookMeta, TextElement } from '../../types/schema.ts';
import { createId, getTodayDateKey, sanitizeExternalUrl } from '../../utils/pageOps.ts';
import { channelStorageKey } from '../../utils/appChannel.ts';
import { monthKeyOf, shiftDateKey, shiftMonthKey } from '../../utils/calendarGrid.ts';
import { MonthCalendarGrid } from '../common/MonthCalendarGrid.tsx';
import { useCalendarAccount, useMonthEvents } from '../common/useMonthEvents.ts';

type CalendarViewMode = 'day' | 'month';
const CALENDAR_VIEW_KEY = channelStorageKey('syncote_cal_view_v1');

function loadCalendarViewMode(): CalendarViewMode {
  try {
    return localStorage.getItem(CALENDAR_VIEW_KEY) === 'month' ? 'month' : 'day';
  } catch {
    return 'day';
  }
}

interface CalendarDrawerProps {
  notebook: NotebookMeta;
  currentPageId: string;
  /** Width the current page has on screen */
  pageWidthPx?: number;
  onJumpToPageId: (pageId: string) => void;
}

function findDateForPage(dateMap: Record<string, string>, pageId: string): string | null {
  for (const [dateKey, pid] of Object.entries(dateMap)) {
    if (pid === pageId) return dateKey;
  }
  return null;
}

function formatKoreanDateHeading(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d);
  const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
  return `${m}월 ${d}일 (${weekdays[dt.getDay()] ?? ''})`;
}

export function CalendarDrawer(props: CalendarDrawerProps) {
  return <AccountCalendarDrawer key={useCalendarAccount()} {...props} />;
}

function AccountCalendarDrawer({
  notebook,
  currentPageId,
  pageWidthPx = 0,
  onJumpToPageId,
}: CalendarDrawerProps) {
  const {
    googleConnected,
    googleSessionExpired,
    settings,
    setCalendarDrawerOpen,
    openSettingsTab,
    setShowDiaryEvents,
    connectGoogleAccount,
    getValidGoogleToken,
    addPageElement,
    setSelectedElementId,
    showToast,
  } = useAppStore();

  const pageMappedDateKey = useMemo(
    () => findDateForPage(notebook.dateMap, currentPageId),
    [notebook.dateMap, currentPageId],
  );

  const [dateOverride, setDateOverride] = useState<{
    anchorKey: string | null;
    date: string;
  } | null>(null);
  const selectedDate =
    dateOverride && dateOverride.anchorKey === pageMappedDateKey
      ? dateOverride.date
      : (pageMappedDateKey ?? getTodayDateKey());
  const setSelectedDate = (next: string | ((prev: string) => string)) => {
    const resolved = typeof next === 'function' ? next(selectedDate) : next;
    setDateOverride({ anchorKey: pageMappedDateKey, date: resolved });
  };

  const cachedEvents = useMemo(
    () => loadCachedCalendarEvents(selectedDate),
    [selectedDate],
  );
  const [liveResult, setLiveResult] = useState<{
    dateKey: string;
    events: CalendarEventItem[];
  } | null>(null);
  const [loadingDate, setLoadingDate] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    dateKey: string;
    message: string;
  } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [viewMode, setViewModeState] = useState<CalendarViewMode>(loadCalendarViewMode);
  const setViewMode = (mode: CalendarViewMode) => {
    setViewModeState(mode);
    setMonthOverride(null);
    try {
      localStorage.setItem(CALENDAR_VIEW_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  };
  const [monthOverride, setMonthOverride] = useState<string | null>(null);
  const viewMonth = monthOverride ?? monthKeyOf(selectedDate);
  const [monthRefreshTick, setMonthRefreshTick] = useState(0);
  const monthEvents = useMonthEvents(viewMonth, monthRefreshTick, viewMode === 'month');
  const pageDates = useMemo(() => new Set(Object.keys(notebook.dateMap)), [notebook.dateMap]);
  const moodByDate = useMemo(() => calendarMoods([notebook]), [notebook]);
  const selectDate = (dateKey: string) => {
    setSelectedDate(dateKey);
    setMonthOverride(null);
  };

  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [newSummary, setNewSummary] = useState('');
  const [newAllDay, setNewAllDay] = useState(false);
  const [newStartTime, setNewStartTime] = useState('09:00');
  const [newEndTime, setNewEndTime] = useState('10:00');
  const [submittingEvent, setSubmittingEvent] = useState(false);

  useEffect(() => {
    if (!googleConnected || googleSessionExpired) return;
    let cancelled = false;
    const dateKey = selectedDate;

    const run = async () => {
      await Promise.resolve();
      if (cancelled) return;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!loadCachedCalendarEvents(dateKey)) {
          setErrorState({
            dateKey,
            message: '오프라인 상태이며 저장된 일정 캐시가 없습니다.',
          });
        }
        setLoadingDate(null);
        return;
      }

      setLoadingDate(dateKey);
      setErrorState(null);
      try {
        const token = await getValidGoogleToken({ interactive: false });
        if (cancelled) return;
        if (!token) {
          setLoadingDate(null);
          if (!loadCachedCalendarEvents(dateKey)) {
            setErrorState({
              dateKey,
              message: 'Google 인증 세션이 만료되었습니다. 다시 연결해 주세요.',
            });
          }
          return;
        }
        const liveEvents = await listCalendarEventsForDate(token, dateKey);
        if (cancelled) return;
        setLiveResult({ dateKey, events: liveEvents });
        setErrorState(null);
      } catch (err) {
        if (cancelled) return;
        const status = (err as { status?: number } | null | undefined)?.status;
        if (status === 401 || status === 403) {
          setErrorState({
            dateKey,
            message: '캘린더 권한이 만료되었습니다. 설정에서 다시 연결해 주세요.',
          });
        } else if (!loadCachedCalendarEvents(dateKey)) {
          setErrorState({
            dateKey,
            message: err instanceof Error ? err.message : '일정을 불러오지 못했습니다.',
          });
        }
      } finally {
        if (!cancelled) {
          setLoadingDate((curr) => (curr === dateKey ? null : curr));
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedDate, googleConnected, googleSessionExpired, getValidGoogleToken, refreshTick]);

  const hasLiveForDate = liveResult?.dateKey === selectedDate;
  const events = hasLiveForDate ? liveResult.events : (cachedEvents ?? []);
  const fromCache = !hasLiveForDate && cachedEvents !== null;
  const loadingEvents =
    googleConnected && !googleSessionExpired && loadingDate === selectedDate;
  const errorMsg = errorState?.dateKey === selectedDate ? errorState.message : null;

  const mappedTargetPageId = notebook.dateMap[selectedDate];
  const canJumpToDatePage =
    Boolean(mappedTargetPageId) && mappedTargetPageId !== currentPageId;

  const insertEventsChecklist = (targetEvents: CalendarEventItem[], label: string) => {
    if (targetEvents.length === 0) return;
    const checklist = buildCalendarChecklistItems(targetEvents);
    const boxHeight = Math.min(0.45, Math.max(0.14, 0.06 + checklist.length * 0.042));
    const el: TextElement = {
      id: createId('el'),
      kind: 'text',
      x: 0.08,
      y: 0.14,
      w: 0.42,
      h: boxHeight,
      rotation: 0,
      mode: 'checklist',
      text: '',
      checklist,
      fontFamily: settings.textDefaults.fontFamily,
      fontSize: newTextSize(settings.textDefaults.fontSize, pageWidthPx),
      color: settings.textDefaults.color,
      backgroundColor: settings.textDefaults.backgroundColor,
      bold: false,
      italic: false,
      align: 'left',
      updatedAt: Date.now(),
    };
    addPageElement(currentPageId, el);
    setSelectedElementId(el.id);
    showToast(label);
  };

  /** After adding or deleting an event; not if the user signed in as someone else for it */
  const showEvents = (account: number, nextList: CalendarEventItem[]) => {
    if (account === getCalendarAccount()) {
      saveCachedCalendarEvents(selectedDate, nextList);
      setLiveResult({ dateKey: selectedDate, events: nextList });
    }
    markMonthEventsStale();
    setMonthRefreshTick((t) => t + 1);
  };

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newSummary.trim();
    if (!title || submittingEvent) return;

    setSubmittingEvent(true);
    const account = getCalendarAccount();
    try {
      const token = await getValidGoogleToken({ interactive: true });
      if (!token) {
        showToast('Google 계정을 먼저 연결해 주세요.');
        return;
      }
      const created = await createCalendarEvent(token, {
        dateKey: selectedDate,
        summary: title,
        allDay: newAllDay,
        startTime: newAllDay ? undefined : newStartTime,
        endTime: newAllDay ? undefined : newEndTime,
      });
      showEvents(account, sortCalendarEvents([...events, created]));
      setNewSummary('');
      setQuickAddOpen(false);
      showToast(`일정 "${created.summary}"을(를) 추가했습니다.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '일정 추가에 실패했습니다.');
    } finally {
      setSubmittingEvent(false);
    }
  };

  const handleDeleteEvent = async (ev: CalendarEventItem) => {
    if (!window.confirm(`"${ev.summary}" 일정을 Google 캘린더에서 삭제할까요?`)) {
      return;
    }
    const account = getCalendarAccount();
    try {
      const token = await getValidGoogleToken({ interactive: true });
      if (!token) {
        showToast('Google 계정을 먼저 연결해 주세요.');
        return;
      }
      await deleteCalendarEvent(token, ev.id);
      showEvents(
        account,
        events.filter((item) => item.id !== ev.id),
      );
      showToast('일정을 삭제했습니다.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '일정 삭제에 실패했습니다.');
    }
  };

  return (
    <aside id="calendar-drawer" className="page-drawer calendar-drawer">
      <div className="page-drawer-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <CalendarDays size={16} color="var(--accent)" />
          <span style={{ fontSize: 13.5, fontWeight: 650 }}>Google 캘린더</span>
          {fromCache && (
            <span className="cal-cache-badge" title="오프라인 저장 캐시에서 표시 중">
              오프라인 캐시
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <div className="segmented-control cal-view-toggle" role="group" aria-label="캘린더 보기">
            {(
              [
                { mode: 'day', label: '일' },
                { mode: 'month', label: '월' },
              ] as { mode: CalendarViewMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.mode}
                type="button"
                id={`btn-calendar-view-${opt.mode}`}
                className={`segmented-btn ${viewMode === opt.mode ? 'is-active' : ''}`}
                aria-pressed={viewMode === opt.mode}
                onClick={() => setViewMode(opt.mode)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {googleConnected && !googleSessionExpired && (
            <button
              type="button"
              id="btn-calendar-refresh"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              disabled={loadingEvents}
              onClick={() => {
                markMonthEventsStale();
                setRefreshTick((t) => t + 1);
                setMonthRefreshTick((t) => t + 1);
              }}
              title="일정 새로고침"
              aria-label="일정 새로고침"
            >
              <RefreshCw size={14} className={loadingEvents ? 'sync-spin' : ''} />
            </button>
          )}
          <button
            type="button"
            id="btn-calendar-close"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => setCalendarDrawerOpen(false)}
            aria-label="캘린더 서랍 닫기"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {notebook.diaryTemplate && (
        <label className="cal-diary-toggle">
          <span>
            다이어리에 일정 표시
            <small>화면에만 보이고 노트에 저장되거나 내보내지지 않습니다</small>
          </span>
          <input
            type="checkbox"
            id="toggle-diary-events"
            checked={settings.showDiaryEvents}
            onChange={(e) => setShowDiaryEvents(e.target.checked)}
          />
        </label>
      )}

      {viewMode === 'month' ? (
        <div className="cal-month-wrap">
          <MonthCalendarGrid
            monthKey={viewMonth}
            selectedDate={selectedDate}
            todayKey={getTodayDateKey()}
            eventsByDate={monthEvents.eventsByDate}
            pageDates={pageDates}
            moodByDate={moodByDate}
            loading={monthEvents.loading}
            onSelectDate={selectDate}
            onChangeMonth={(mk, delta) => setMonthOverride(shiftMonthKey(mk, delta))}
            onToday={() => selectDate(getTodayDateKey())}
          />
        </div>
      ) : (
      <div className="cal-nav-bar">
        <button
          type="button"
          id="btn-calendar-prev-day"
          className="icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => setSelectedDate((prev) => shiftDateKey(prev, -1))}
          title="이전 날짜"
          aria-label="이전 날짜"
        >
          <ChevronLeft size={15} />
        </button>

        <input
          id="input-calendar-date"
          type="date"
          className="cal-date-input"
          value={selectedDate}
          onChange={(e) => {
            if (e.target.value) setSelectedDate(e.target.value);
          }}
          aria-label="날짜 선택"
        />

        <button
          type="button"
          id="btn-calendar-next-day"
          className="icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => setSelectedDate((prev) => shiftDateKey(prev, 1))}
          title="다음 날짜"
          aria-label="다음 날짜"
        >
          <ChevronRight size={15} />
        </button>

        <button
          type="button"
          id="btn-calendar-today"
          className="btn"
          style={{ height: 28, padding: '0 8px', fontSize: 11.5 }}
          onClick={() => setSelectedDate(getTodayDateKey())}
        >
          오늘
        </button>
      </div>
      )}

      <div className="cal-subhead">
        <span>{formatKoreanDateHeading(selectedDate)}</span>
        {pageMappedDateKey === selectedDate && (
          <span className="cal-linked-tag">현재 페이지 날짜</span>
        )}
      </div>

      {canJumpToDatePage && mappedTargetPageId && (
        <div className="cal-jump-banner">
          <button
            type="button"
            id="btn-calendar-jump-page"
            className="btn"
            style={{ width: '100%', height: 30, fontSize: 12 }}
            onClick={() => onJumpToPageId(mappedTargetPageId)}
          >
            이 날짜 페이지로 이동
          </button>
        </div>
      )}

      <div className="page-drawer-body">
        {!googleConnected ? (
          <div className="cal-empty-state">
            <CalendarDays size={26} color="var(--text-muted)" />
            <div style={{ fontSize: 13, fontWeight: 600 }}>Google 캘린더 연결 안 됨</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Google 계정을 연결하면 날짜별 일정을 확인하고 다이어리 페이지에 체크리스트로 바로
              넣을 수 있습니다.
            </div>
            <button
              type="button"
              id="btn-calendar-open-settings"
              className="btn btn-primary"
              style={{ marginTop: 4 }}
              onClick={() => openSettingsTab('sync')}
            >
              Google 계정 연결하기
            </button>
          </div>
        ) : googleSessionExpired ? (
          <div className="cal-empty-state">
            <div style={{ fontSize: 13, fontWeight: 600 }}>Google 로그인 만료됨</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              일정을 새로 불러오려면 다시 연결해 주세요.
            </div>
            <button
              type="button"
              id="btn-calendar-reconnect"
              className="btn btn-primary"
              onClick={() => void connectGoogleAccount()}
            >
              다시 연결
            </button>
          </div>
        ) : (
          <>
            <div className="cal-toolbar-row">
              <button
                type="button"
                id="btn-calendar-new-event"
                className="btn"
                style={{ flex: 1, height: 30, fontSize: 12 }}
                onClick={() => setQuickAddOpen((v) => !v)}
              >
                <Plus size={14} /> 새 일정
              </button>

              {events.length > 0 && (
                <button
                  type="button"
                  id="btn-calendar-insert-all"
                  title="이날 일정을 체크리스트로 페이지에 넣기"
                  className="btn btn-primary"
                  style={{ flex: 1.4, height: 30, fontSize: 12 }}
                  onClick={() =>
                    insertEventsChecklist(
                      events,
                      `${events.length}개 일정을 체크리스트로 페이지에 삽입했습니다.`,
                    )
                  }
                >
                  <CheckSquare size={14} /> 모두 페이지에 넣기
                </button>
              )}
            </div>

            {quickAddOpen && (
              <form
                id="form-calendar-quick-add"
                className="cal-quick-form"
                onSubmit={(e) => void handleQuickAddSubmit(e)}
              >
                <input
                  id="input-cal-title"
                  type="text"
                  className="text-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  placeholder="일정 제목 입력..."
                  value={newSummary}
                  onChange={(e) => setNewSummary(e.target.value)}
                  required
                />
                <label className="cal-allday-row">
                  <input
                    id="chk-cal-all-day"
                    type="checkbox"
                    checked={newAllDay}
                    onChange={(e) => setNewAllDay(e.target.checked)}
                  />
                  <span>종일 일정</span>
                </label>
                {!newAllDay && (
                  <div className="cal-time-row">
                    <input
                      id="input-cal-start"
                      type="time"
                      className="text-input"
                      style={{ height: 30, fontSize: 12, padding: '0 8px' }}
                      value={newStartTime}
                      onChange={(e) => setNewStartTime(e.target.value)}
                    />
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>~</span>
                    <input
                      id="input-cal-end"
                      type="time"
                      className="text-input"
                      style={{ height: 30, fontSize: 12, padding: '0 8px' }}
                      value={newEndTime}
                      onChange={(e) => setNewEndTime(e.target.value)}
                    />
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 28, fontSize: 11.5 }}
                    onClick={() => setQuickAddOpen(false)}
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    id="btn-cal-submit-event"
                    className="btn btn-primary"
                    style={{ height: 28, fontSize: 11.5 }}
                    disabled={submittingEvent || !newSummary.trim()}
                  >
                    {submittingEvent ? '저장 중...' : '저장'}
                  </button>
                </div>
              </form>
            )}

            {errorMsg && <div className="sync-error-box">{errorMsg}</div>}

            {loadingEvents && events.length === 0 ? (
              <div className="cal-empty-state" style={{ padding: '24px 12px' }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  일정을 불러오는 중...
                </span>
              </div>
            ) : events.length === 0 ? (
              <div className="cal-empty-state" style={{ padding: '24px 12px' }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  선택한 날짜에 일정이 없습니다.
                </span>
              </div>
            ) : (
              <div className="cal-event-list">
                {events.map((ev) => {
                  const safeHtmlLink = sanitizeExternalUrl(ev.htmlLink);
                  return (
                  <div key={ev.id} className="cal-event-card">
                    <div className="cal-event-head">
                      <span className="cal-event-time">{formatEventTimeLabel(ev)}</span>
                      <div className="cal-event-actions">
                        <button
                          type="button"
                          className="btn"
                          style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                          onClick={() =>
                            insertEventsChecklist([ev], `"${ev.summary}" 일정을 페이지에 넣었습니다.`)
                          }
                          title="이 일정을 페이지에 체크리스트로 넣기"
                        >
                          <CalendarPlus size={12} /> 페이지에 넣기
                        </button>
                        {safeHtmlLink && (
                          <a
                            href={safeHtmlLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="icon-btn"
                            style={{ width: 24, height: 24 }}
                            title="Google 캘린더에서 열기"
                            aria-label="Google 캘린더에서 열기"
                          >
                            <ExternalLink size={12} />
                          </a>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 24, height: 24, color: 'var(--danger, #dc2626)' }}
                          onClick={() => void handleDeleteEvent(ev)}
                          title="일정 삭제"
                          aria-label="일정 삭제"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="cal-event-title">{ev.summary}</div>
                    {ev.location && (
                      <div className="cal-event-loc">
                        <MapPin size={11} />
                        <span>{ev.location}</span>
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
