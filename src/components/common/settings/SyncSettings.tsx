import { useState } from 'react';
import { Cloud, LogOut, RefreshCw } from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore.ts';
import { getBuildGoogleClientId, getConfiguredClientId } from '../../../sync/googleAuth.ts';
import { describeSyncStatus } from '../../../sync/statusText.ts';
import { DRIVE_ROOT_FOLDER_NAME } from '../../../utils/appChannel.ts';
import { SettingsRow, SwitchRow } from './SettingsRow.tsx';

export function SyncSettings() {
  const {
    settings,
    googleUser,
    googleConnected,
    googleSessionExpired,
    syncStatus,
    pendingSyncCount,
    lastSyncedAt,
    lastSyncSummary,
    syncError,
    setGoogleClientId,
    setAutoSyncEnabled,
    connectGoogleAccount,
    disconnectGoogleAccount,
    syncNow,
  } = useAppStore();
  const [connecting, setConnecting] = useState(false);
  const buildClientId = getBuildGoogleClientId();
  const hasClientId = Boolean(getConfiguredClientId(settings.googleClientId));
  // Without an ID there is nothing to connect with: show where it goes
  const [advancedOpen, setAdvancedOpen] = useState(!hasClientId);
  const status = describeSyncStatus({ googleConnected, googleSessionExpired, syncStatus, pendingSyncCount });
  const needsConnect = !googleConnected || googleSessionExpired;

  return (
    <>
      <div className="settings-group settings-hero">
        <strong id="sync-state">
          {status.tone && <span className={`sync-dot is-inline ${status.tone}`} aria-hidden="true" />}
          {status.text}
        </strong>
        {googleConnected && googleUser ? (
          <p>
            {googleUser.email}
            <br />
            Drive의 <code>{DRIVE_ROOT_FOLDER_NAME}/</code> 폴더에 보관합니다
          </p>
        ) : (
          <p>연결하면 노트가 Google Drive에 보관되고, 캘린더 일정을 다이어리에서 볼 수 있습니다.</p>
        )}
        {!hasClientId && needsConnect && <p>아래 고급 설정에서 클라이언트 ID를 먼저 입력해 주세요.</p>}
        <div className="settings-hero-actions">
          {needsConnect ? (
            <button
              type="button"
              id="btn-google-connect"
              className="btn btn-primary"
              disabled={connecting || !hasClientId}
              onClick={() => {
                setConnecting(true);
                void connectGoogleAccount().finally(() => setConnecting(false));
              }}
            >
              <Cloud size={18} />
              {connecting
                ? '연결 중...'
                : googleSessionExpired
                  ? 'Google 계정 다시 연결'
                  : 'Google 계정 연결'}
            </button>
          ) : (
            <button
              type="button"
              id="btn-sync-now"
              className="btn btn-primary"
              disabled={syncStatus === 'syncing' || syncStatus === 'offline'}
              onClick={() => void syncNow()}
            >
              <RefreshCw size={16} className={syncStatus === 'syncing' ? 'sync-spin' : ''} />
              {syncStatus === 'syncing' ? '동기화 중...' : '지금 동기화'}
            </button>
          )}
          {googleConnected && (
            <button
              type="button"
              id="btn-google-disconnect"
              className="btn"
              onClick={() => void disconnectGoogleAccount({ revoke: true })}
            >
              <LogOut size={16} /> 연결 해제
            </button>
          )}
        </div>
        {syncError && <div className="sync-error-box">{syncError}</div>}
      </div>

      <div className="settings-group">
        <SwitchRow
          id="chk-auto-sync"
          title="자동 동기화"
          hint="쓰고 나면 알아서 올립니다"
          checked={settings.autoSyncEnabled}
          onChange={setAutoSyncEnabled}
        />
        <SettingsRow
          title="마지막 동기화"
          hint={`올릴 변경 ${pendingSyncCount}건${lastSyncSummary ? ` · ${lastSyncSummary}` : ''}`}
        >
          <span className="settings-value">
            {lastSyncedAt
              ? new Date(lastSyncedAt).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
              : '기록 없음'}
          </span>
        </SettingsRow>
      </div>

      <details
        id="sync-advanced"
        className="settings-group settings-advanced"
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
      >
        <summary className="settings-row">
          <span className="settings-row-text">
            <strong>고급 설정</strong>
            <span>클라이언트 ID 입력과 발급 안내</span>
          </span>
        </summary>
        <div className="settings-advanced-body">
          <label className="field-label" htmlFor="input-google-client-id">
            Google OAuth 클라이언트 ID (웹 애플리케이션)
          </label>
          <input
            id="input-google-client-id"
            type="text"
            className="text-input"
            value={settings.googleClientId}
            placeholder={
              buildClientId
                ? `기본 ID 사용 중 (${buildClientId.slice(0, 14)}...)`
                : '예: 1234567890-xxxx.apps.googleusercontent.com'
            }
            onChange={(e) => setGoogleClientId(e.target.value)}
          />
          <strong>발급 방법</strong>
        <ol>
          <li>
            Google Cloud Console에서 <strong>Google Drive API</strong>와{' '}
            <strong>Google Calendar API</strong>를 활성화합니다.
          </li>
          <li>
            OAuth 동의 화면 구성 후 <strong>웹 애플리케이션</strong> OAuth 클라이언트 ID를
            생성합니다.
          </li>
          <li>
            승인된 자바스크립트 원본에{' '}
            <code>https://sprout0.github.io</code> (로컬 테스트 시{' '}
            <code>http://localhost:5173</code>)를 추가합니다.
          </li>
          <li>
            발급된 클라이언트 ID를 위 입력란에 붙여넣거나 GitHub Actions 변수{' '}
            <code>VITE_GOOGLE_CLIENT_ID</code>로 저장하면 모든 기기에서 동일 계정으로
            동기화됩니다.
          </li>
        </ol>
        </div>
      </details>
    </>
  );
}
