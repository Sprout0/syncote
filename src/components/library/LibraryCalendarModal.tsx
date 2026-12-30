import { useEffect, useMemo, useState } from 'react';
import { calendarMoods } from '../../engine/tracker.ts';
import { BookOpen, CalendarDays, ExternalLink, MapPin, RefreshCw, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { formatEventTimeLabel } from '../../sync/calendarClient.ts';
import type { NotebookMeta } from '../../types/schema.ts';
import { monthKeyOf, parseDateKey, shiftMonthKey } from '../../utils/calendarGrid.ts';
import { getTodayDateKey, sanitizeExternalUrl } from '../../utils/pageOps.ts';
import { MonthCalendarGrid } from '../common/MonthCalendarGrid.tsx';
import { useCalendarAccount, useMonthEvents } from '../common/useMonthEvents.ts';

interface LibraryCalendarModalProps {
  notebooks: NotebookMeta[];
  onClose: () => void;
}

function formatDayHeading(dateKey: string): string {
  const dt = parseDateKey(dateKey);
  if (!dt) return dateKey;
  const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${weekdays[dt.getDay()]})`;
}

/**
 * Month calendar reachable from the library: Google Calendar events plus the diary pages
 * linked to each date, with a shortcut to open that page.
 */
export function LibraryCalendarModal(props: LibraryCalendarModalProps) {
  return <AccountCalendarModal key={useCalendarAccount()} {...props} />;
}

function AccountCalendarModal({ notebooks, onClose }: LibraryCalendarModalProps) {
  const googleConnected = useAppStore((s) => s.googleConnected);
  const googleSessionExpired = useAppStore((s) => s.googleSessionExpired);
  const openNotebook = useAppStore((s) => s.openNotebook);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const connectGoogleAccount = useAppStore((s) => s.connectGoogleAccount);

  const todayKey = getTodayDateKey();
  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [monthKey, setMonthKey] = useState(monthKeyOf(todayKey));
  const [refreshTick, setRefreshTick] = useState(0);
  const { eventsByDate, loading, error, fromCache } = useMonthEvents(monthKey, refreshTick);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeNotebooks = useMemo(() => notebooks.filter((n) => !n.trashedAt), [notebooks]);
  // The main diary's mood wins when several notebooks recorded one for the same day
  const moodByDate = useMemo(
    () =>
      calendarMoods(
        [...activeNotebooks].sort((a, b) => Number(b.isPrimaryDiary) - Number(a.isPrimaryDiary)),
      ),
    [activeNotebooks],
  );
  const pageDates = useMemo(() => {
    const set = new Set<string>();
    for (const nb of activeNotebooks) {
      for (const key of Object.keys(nb.dateMap)) set.add(key);
    }
    return set;
  }, [activeNotebooks]);

  const linkedPages = activeNotebooks
    .filter((nb) => nb.dateMap[selectedDate])
    .sort((a, b) => Number(Boolean(b.isPrimaryDiary)) - Number(Boolean(a.isPrimaryDiary)))
    .map((nb) => ({ notebook: nb, pageId: nb.dateMap[selectedDate] }));
  const dayEvents = eventsByDate[selectedDate] ?? [];

  const selectDate = (dateKey: string) => {
    setSelectedDate(dateKey);
    setMonthKey(monthKeyOf(dateKey));
  };

  const openPage = (notebookId: string, pageId: string) => {
    onClose();
    void openNotebook(notebookId, pageId);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        id="library-calendar-modal"
        className="modal-card library-calendar-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-calendar-title"
      >
        <div className="modal-header">
          <h2 id="library-calendar-title" className="modal-title library-calendar-heading">
            <CalendarDays size={18} color="var(--accent)" /> 캘린더
            {fromCache && <span className="cal-cache-badge">오프라인 캐시</span>}
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {googleConnected && !googleSessionExpired && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setRefreshTick((t) => t + 1)}
                disabled={loading}
                aria-label="일정 새로고침"
                title="일정 새로고침"
              >
                <RefreshCw size={15} className={loading ? 'sync-spin' : ''} />
              </button>
            )}
            <button
              type="button"
              id="btn-library-calendar-close"
              className="icon-btn"
              onClick={onClose}
              aria-label="닫기"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="library-calendar-body">
          <MonthCalendarGrid
            variant="full"
            monthKey={monthKey}
            selectedDate={selectedDate}
            todayKey={todayKey}
            eventsByDate={eventsByDate}
            pageDates={pageDates}
            moodByDate={moodByDate}
            loading={loading}
            onSelectDate={selectDate}
            onChangeMonth={(mk, delta) => setMonthKey(shiftMonthKey(mk, delta))}
            onToday={() => selectDate(todayKey)}
          />

          <section className="library-calendar-day" aria-label="선택한 날짜">
            <div className="library-calendar-day-title">{formatDayHeading(selectedDate)}</div>

            {linkedPages.length > 0 && (
              <div className="library-calendar-pages">
                {linkedPages.map(({ notebook, pageId }) => (
                  <button
                    key={notebook.id}
                    type="button"
                    className="btn library-calendar-page-btn"
                    onClick={() => openPage(notebook.id, pageId)}
                  >
                    <BookOpen size={14} />
                    <span>{notebook.title}</span>
                    <span className="library-calendar-page-hint">페이지 열기</span>
                  </button>
                ))}
              </div>
            )}

            {!googleConnected ? (
              <div className="cal-empty-state">
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  Google 계정을 연결하면 이 달력에 일정이 함께 표시됩니다.
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    onClose();
                    openSettingsTab('sync');
                  }}
                >
                  Google 계정 연결하기
                </button>
              </div>
            ) : googleSessionExpired ? (
              <div className="cal-empty-state">
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Google 로그인이 만료되었습니다.
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void connectGoogleAccount()}
                >
                  다시 연결
                </button>
              </div>
            ) : (
              <>
                {error && <div className="sync-error-box">{error}</div>}
                {dayEvents.length === 0 ? (
                  <div className="library-calendar-empty">
                    {loading ? '일정을 불러오는 중...' : '일정이 없습니다.'}
                  </div>
                ) : (
                  <div className="cal-event-list">
                    {dayEvents.map((ev) => {
                      const link = sanitizeExternalUrl(ev.htmlLink);
                      return (
                        <div key={ev.id} className="cal-event-card">
                          <div className="cal-event-head">
                            <span className="cal-event-time">{formatEventTimeLabel(ev)}</span>
                            {link && (
                              <a
                                href={link}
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
          </section>
        </div>
      </div>
    </div>
  );
}
