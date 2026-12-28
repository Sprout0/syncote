import { useEffect, useState } from 'react';
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Cloud,
  HardDrive,
  PenLine,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { getLastBackupAt } from '../../db/backup.ts';
import { useAppStore, type SettingsTab } from '../../store/useAppStore.ts';
import { describeSyncStatus } from '../../sync/statusText.ts';
import { PHONE_QUERY, useMediaQuery } from '../../utils/useMediaQuery.ts';
import { BackupCard } from './BackupCard.tsx';
import { DisplaySettings } from './settings/DisplaySettings.tsx';
import { displaySummary, penSummary } from './settings/labels.ts';
import { PenSettings } from './settings/PenSettings.tsx';
import { StorageSettings } from './settings/StorageSettings.tsx';
import { SyncSettings } from './settings/SyncSettings.tsx';
import { ToolbarSettingsPanel } from './ToolbarSettingsPanel.tsx';

const SECTIONS: { tab: SettingsTab; title: string; icon: typeof Sun; Body: () => React.JSX.Element }[] = [
  { tab: 'display', title: '화면', icon: Sun, Body: DisplaySettings },
  { tab: 'pen', title: '필기', icon: PenLine, Body: PenSettings },
  { tab: 'toolbar', title: '도구줄 버튼', icon: SlidersHorizontal, Body: ToolbarSettingsPanel },
  { tab: 'sync', title: 'Google 동기화', icon: Cloud, Body: SyncSettings },
  { tab: 'backup', title: '백업', icon: Archive, Body: BackupCard },
  { tab: 'storage', title: '저장 공간', icon: HardDrive, Body: StorageSettings },
];

/** Six sections beside their content; on phones first the list, then one section */
export function SettingsModal() {
  const state = useAppStore();
  const { settings, settingsTab, setSettingsTab, setSettingsOpen } = state;
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [lastBackupAt, setLastBackupAt] = useState<number | null>(null);
  const close = () => setSettingsOpen(false);

  // Read again when moving between sections: a backup may have been made just now
  useEffect(() => {
    let alive = true;
    void getLastBackupAt()
      .then((at) => alive && setLastBackupAt(at))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [settingsTab]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) setSettingsOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [setSettingsOpen]);

  const summary: Record<SettingsTab, string> = {
    display: displaySummary(settings),
    pen: penSummary(settings),
    toolbar: '순서와 숨기기',
    sync: describeSyncStatus(state).text,
    backup: lastBackupAt
      ? `마지막 백업 ${new Date(lastBackupAt).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })}`
      : '아직 백업한 적 없음',
    storage: '이미지 화질, 용량',
  };

  const shown = SECTIONS.find((s) => s.tab === settingsTab) ?? (isPhone ? null : SECTIONS[0]);

  const nav = (
    <nav className="settings-nav" aria-label="설정 항목">
      {SECTIONS.map(({ tab, title, icon: Icon }) => (
        <button
          key={tab}
          type="button"
          id={`tab-settings-${tab}`}
          aria-current={shown?.tab === tab ? 'true' : undefined}
          onClick={() => setSettingsTab(tab)}
        >
          <Icon size={20} />
          <span className="settings-row-text">
            <strong>{title}</strong>
            <span>{summary[tab]}</span>
          </span>
          {isPhone && <ChevronRight size={18} />}
        </button>
      ))}
    </nav>
  );

  const closeButton = (
    <button type="button" className="icon-btn bar-btn" onClick={close} aria-label="닫기">
      <X size={20} />
    </button>
  );

  return (
    <div className="modal-backdrop settings-backdrop" onClick={close}>
      <div
        className={`settings-modal ${isPhone ? 'is-phone' : ''}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="설정"
      >
        {!isPhone && (
          <div className="settings-side">
            <h2>설정</h2>
            {nav}
          </div>
        )}
        {isPhone && !shown && (
          <>
            <header className="settings-head">
              {closeButton}
              <h2>설정</h2>
            </header>
            <div className="settings-body">{nav}</div>
          </>
        )}
        {shown && (
          <section className="settings-pane">
            <header className="settings-head">
              {isPhone && (
                <button
                  type="button"
                  className="icon-btn bar-btn"
                  onClick={() => setSettingsTab(null)}
                  aria-label="설정 목록으로"
                >
                  <ChevronLeft size={22} />
                </button>
              )}
              <h2>{shown.title}</h2>
              {closeButton}
            </header>
            <div className="settings-body" key={shown.tab}>
              <shown.Body />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
