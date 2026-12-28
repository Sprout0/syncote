import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  LogOut,
  PenTool,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  isSPenHoverButtonSignal,
  isSPenSideButtonEraser,
} from '../../engine/gestures.ts';
import { IMAGE_QUALITY_PRESETS } from '../../engine/imageOptimize.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import { BackupCard } from './BackupCard.tsx';
import { StorageStatusCard } from './StorageStatusCard.tsx';
import { ToolbarSettingsPanel } from './ToolbarSettingsPanel.tsx';
import { getBuildGoogleClientId, getConfiguredClientId } from '../../sync/googleAuth.ts';
import { DRIVE_ROOT_FOLDER_NAME } from '../../utils/appChannel.ts';
import type { ImageQualityPreset, SPenButtonAction, ThemeMode, ToolbarDock } from '../../types/schema.ts';

interface PenProbeSnapshot {
  eventName: string;
  pointerType: string;
  button: number;
  buttons: number;
  pressure: number;
  statusLabel: string;
  detected: boolean;
}

interface LastDownProbe {
  pointerType: string;
  button: number;
  buttons: number;
  pressure: number;
}

function classifyProbe(native: PointerEvent): { statusLabel: string; detected: boolean } {
  if (isSPenSideButtonEraser(native)) {
    return { statusLabel: '측면 지우개 버튼 감지됨 ✓', detected: true };
  }
  if (isSPenHoverButtonSignal(native)) {
    return { statusLabel: '호버 지우개 버튼 감지됨 ✓', detected: true };
  }
  if (native.pointerType === 'pen' && native.buttons > 0 && native.pressure > 0) {
    return { statusLabel: 'S펜 필기 접촉', detected: false };
  }
  if (native.pointerType === 'pen' && native.buttons === 0) {
    return { statusLabel: 'S펜 호버 대기', detected: false };
  }
  return { statusLabel: '일반 터치/마우스', detected: false };
}

export function SettingsModal() {
  const {
    settings,
    settingsTab,
    setSettingsTab,
    googleUser,
    googleConnected,
    googleSessionExpired,
    syncStatus,
    pendingSyncCount,
    lastSyncedAt,
    lastSyncSummary,
    syncError,
    setSettingsOpen,
    setThemeMode,
    setToolbarDock,
    setPalmRejection,
    setPdfNightMode,
    setShapeSnapEnabled,
    setScribbleEraseEnabled,
    setSPenButtonAction,
    setImageQualityPreset,
    setGoogleClientId,
    setAutoSyncEnabled,
    connectGoogleAccount,
    disconnectGoogleAccount,
    syncNow,
  } = useAppStore();

  const [connectingGoogle, setConnectingGoogle] = useState(false);

  const testerRef = useRef<HTMLDivElement>(null);
  const [liveProbe, setLiveProbe] = useState<PenProbeSnapshot | null>(null);
  const [lastDown, setLastDown] = useState<LastDownProbe | null>(null);
  const [eventLog, setEventLog] = useState<{ id: number; summary: string }[]>([]);
  const logSeqRef = useRef(0);
  const prevEventTsRef = useRef<number>(0);
  const prevTransitionRef = useRef<{
    pointerType: string;
    buttons: number;
    hasPressure: boolean;
  } | null>(null);
  const prevRawTransitionRef = useRef<{
    buttons: number;
    hasPressure: boolean;
  } | null>(null);

  useEffect(() => {
    const el = testerRef.current;
    if (!el) return;

    const appendTimedLog = (summary: string) => {
      logSeqRef.current += 1;
      const entryId = logSeqRef.current;
      setEventLog((curr) => [{ id: entryId, summary }, ...curr].slice(0, 10));
    };

    const nextDeltaMs = () => {
      const nowTs = Math.round(performance.now());
      const deltaMs = prevEventTsRef.current > 0 ? Math.max(0, nowTs - prevEventTsRef.current) : 0;
      prevEventTsRef.current = nowTs;
      return deltaMs;
    };

    const onTouchStart = (ev: TouchEvent) => {
      const t = ev.changedTouches.item ? ev.changedTouches.item(0) : ev.changedTouches[0];
      const touchType = (t as (Touch & { touchType?: string }) | undefined)?.touchType ?? 'n/a';
      const id = t ? t.identifier : -1;
      const force = t && typeof t.force === 'number' ? t.force.toFixed(2) : '0.00';
      const deltaMs = nextDeltaMs();
      appendTimedLog(
        `${'tstart'.padEnd(6, ' ')} id=${id} +${deltaMs}ms touches=${ev.touches.length} type=${touchType} f=${force}`,
      );
    };

    const onTouchEnd = (ev: TouchEvent) => {
      const t = ev.changedTouches.item ? ev.changedTouches.item(0) : ev.changedTouches[0];
      const id = t ? t.identifier : -1;
      const deltaMs = nextDeltaMs();
      appendTimedLog(`${'tend'.padEnd(6, ' ')} id=${id} +${deltaMs}ms touches=${ev.touches.length}`);
    };

    const onPointerRawUpdate = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (pe.pointerType !== 'pen') return;
      const hasPressure = pe.pressure > 0;
      const prev = prevRawTransitionRef.current;
      if (prev && prev.buttons === pe.buttons && prev.hasPressure === hasPressure) {
        return;
      }
      prevRawTransitionRef.current = { buttons: pe.buttons, hasPressure };
      const deltaMs = nextDeltaMs();
      appendTimedLog(
        `${'raw'.padEnd(6, ' ')} id=${pe.pointerId} +${deltaMs}ms pen btn=${pe.button} btns=${pe.buttons} p=${pe.pressure.toFixed(2)}`,
      );
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('pointerrawupdate', onPointerRawUpdate, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('pointerrawupdate', onPointerRawUpdate);
    };
  }, [settingsTab]);

  const inspectPointer = (
    e: React.PointerEvent<HTMLDivElement>,
    eventName: 'down' | 'move' | 'up' | 'cancel' | 'leave',
  ) => {
    const native = e.nativeEvent;
    const pointerType = native.pointerType || 'unknown';
    const { statusLabel, detected } = classifyProbe(native);
    setLiveProbe({
      eventName,
      pointerType,
      button: native.button,
      buttons: native.buttons,
      pressure: native.pressure,
      statusLabel,
      detected,
    });

    if (eventName === 'down') {
      setLastDown({
        pointerType,
        button: native.button,
        buttons: native.buttons,
        pressure: native.pressure,
      });
    }

    const hasPressure = native.pressure > 0;
    const prev = prevTransitionRef.current;
    const transitioned =
      !prev ||
      prev.pointerType !== pointerType ||
      prev.buttons !== native.buttons ||
      prev.hasPressure !== hasPressure;

    if (eventName !== 'move' || transitioned) {
      const nowTs = Math.round(performance.now());
      const deltaMs = prevEventTsRef.current > 0 ? Math.max(0, nowTs - prevEventTsRef.current) : 0;
      prevEventTsRef.current = nowTs;
      prevTransitionRef.current = { pointerType, buttons: native.buttons, hasPressure };
      logSeqRef.current += 1;
      const entryId = logSeqRef.current;
      const summary = `${eventName.padEnd(6, ' ')} id=${native.pointerId} +${deltaMs}ms ${pointerType} btn=${native.button} btns=${native.buttons} p=${native.pressure.toFixed(2)} (${statusLabel})`;
      setEventLog((curr) => [{ id: entryId, summary }, ...curr].slice(0, 10));
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="modal-header">
          <h2 className="modal-title">Syncote 환경설정</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsOpen(false)}
            aria-label="닫기"
          >
            <X size={18} />
          </button>
        </div>

        <div className="segmented-control settings-tabs" role="tablist" aria-label="설정 분류">
          {(
            [
              { tab: 'general', label: '일반' },
              { tab: 'toolbar', label: '툴바' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.tab}
              type="button"
              role="tab"
              id={`tab-settings-${opt.tab}`}
              aria-selected={settingsTab === opt.tab}
              className={`segmented-btn ${settingsTab === opt.tab ? 'is-active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setSettingsTab(opt.tab)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {settingsTab === 'toolbar' ? (
          <ToolbarSettingsPanel />
        ) : (
        <>
        <div className="field-group">
          <span className="field-label">화면 테마</span>
          <div className="segmented-control">
            {(
              [
                { value: 'light', label: '라이트' },
                { value: 'dark', label: '다크' },
                { value: 'system', label: '시스템' },
              ] as { value: ThemeMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`segmented-btn ${settings.themeMode === opt.value ? 'is-active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setThemeMode(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field-group">
          <span className="field-label">필기 툴바 위치</span>
          <div className="segmented-control">
            {(
              [
                { value: 'top', label: '상단' },
                { value: 'left', label: '좌측' },
                { value: 'right', label: '우측' },
              ] as { value: ToolbarDock; label: string }[]
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`segmented-btn ${settings.toolbarDock === opt.value ? 'is-active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setToolbarDock(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
          <div>
            <div>PDF 야간 반전 모드</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400 }}>
              화면 표시만 반전되며 PDF 내보내기 원본은 유지됩니다
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.pdfNightMode}
            onChange={(e) => setPdfNightMode(e.target.checked)}
          />
        </label>

        <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
          <div>
            <div>펜 전용 모드 (팜 리젝션)</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400 }}>
              활성화 시 스타일러스(애플펜슬·S펜)와 마우스만 필기되고 손가락은 스크롤만 수행합니다
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.palmRejection}
            onChange={(e) => setPalmRejection(e.target.checked)}
          />
        </label>

        <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
          <div>
            <div>도형 자동 보정</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400 }}>
              직선·화살표·원·사각형·삼각형을 그린 뒤 끝에서 잠깐 멈추면 깔끔하게 보정합니다
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.shapeSnapEnabled}
            onChange={(e) => setShapeSnapEnabled(e.target.checked)}
          />
        </label>

        <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
          <div>
            <div>문질러 지우기</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400 }}>
              펜으로 글씨 위를 지그재그로 빠르게 문지르면 그 부분 필기가 지워집니다
            </div>
          </div>
          <input
            type="checkbox"
            id="toggle-scribble-erase"
            checked={settings.scribbleEraseEnabled}
            onChange={(e) => setScribbleEraseEnabled(e.target.checked)}
          />
        </label>

        <div className="field-group">
          <span className="field-label">S펜 측면 버튼 동작 (갤럭시 탭)</span>
          <div
            className="segmented-control"
            id="spen-action-selector"
            style={{ flexWrap: 'wrap' }}
          >
            {(
              [
                { value: 'off', label: '끄기' },
                { value: 'toggle', label: '지우개 전환' },
                { value: 'one-shot', label: '1회 지우기' },
                { value: 'contact-erase', label: '누른 채 지우기' },
              ] as { value: SPenButtonAction; label: string }[]
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`segmented-btn ${settings.sPenButtonAction === opt.value ? 'is-active' : ''}`}
                style={{ flex: '1 1 auto', whiteSpace: 'nowrap' }}
                onClick={() => setSPenButtonAction(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            끄기(기본): 호버 버튼 무시 · 지우개 전환: 버튼 누를 때마다 지우개↔최근 펜 전환 · 1회 지우기: 호버 버튼 한 번 누른 뒤 문질러 지우면 자동 펜 복귀(크롬 안드로이드 추천) · 누른 채 지우기: 버튼 누른 채 화면에 대고 문지르기(크롬은 브라우저 제한으로 동시 입력을 차단할 수 있어 삼성 인터넷 권장)
          </div>
        </div>

        {/* S Pen Side Button Signal Probe */}
        <div
          ref={testerRef}
          id="spen-signal-tester"
          onContextMenu={(e) => {
            e.preventDefault();
            const pe = e.nativeEvent as unknown as Partial<PointerEvent>;
            const nowTs = Math.round(performance.now());
            const deltaMs = prevEventTsRef.current > 0 ? Math.max(0, nowTs - prevEventTsRef.current) : 0;
            prevEventTsRef.current = nowTs;
            logSeqRef.current += 1;
            const entryId = logSeqRef.current;
            const pType = pe.pointerType || 'mouse';
            const btn = typeof pe.button === 'number' ? pe.button : -1;
            const btns = typeof pe.buttons === 'number' ? pe.buttons : 0;
            const summary = `${'ctx'.padEnd(6, ' ')} +${deltaMs}ms ${pType} btn=${btn} btns=${btns}`;
            setEventLog((curr) => [{ id: entryId, summary }, ...curr].slice(0, 10));
          }}
          onPointerDown={(e) => inspectPointer(e, 'down')}
          onPointerMove={(e) => {
            if (e.buttons > 0 || e.pointerType === 'pen') inspectPointer(e, 'move');
          }}
          onPointerUp={(e) => inspectPointer(e, 'up')}
          onPointerCancel={(e) => inspectPointer(e, 'cancel')}
          onPointerLeave={(e) => {
            if (e.pointerType === 'pen') inspectPointer(e, 'leave');
          }}
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-surface-elevated)',
            border: '1px dashed var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 650 }}>
              <PenTool size={14} color="var(--accent)" />
              S펜 지우개 버튼 테스트 영역
            </div>
            {eventLog.length > 0 && (
              <button
                type="button"
                className="btn"
                style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                onClick={(e) => {
                  e.stopPropagation();
                  setEventLog([]);
                  setLastDown(null);
                  setLiveProbe(null);
                  prevTransitionRef.current = null;
                  prevRawTransitionRef.current = null;
                }}
              >
                기록 지우기
              </button>
            )}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            갤럭시 탭에서 S펜을 화면 위(호버)에 띄운 채 측면 버튼을 누르거나 화면을 터치해 신호를 확인하세요.
          </div>
          <div
            id="spen-probe-live"
            style={{
              fontSize: 12,
              fontFamily: 'monospace',
              color: liveProbe?.detected ? 'var(--accent)' : 'var(--text-primary)',
              fontWeight: liveProbe?.detected ? 650 : 400,
            }}
          >
            {liveProbe
              ? `type=${liveProbe.pointerType} | btn=${liveProbe.button} | btns=${liveProbe.buttons} | p=${liveProbe.pressure.toFixed(2)} | ${liveProbe.statusLabel}`
              : '여기를 터치하거나 S펜 호버 버튼으로 테스트하세요'}
          </div>
          <div
            id="spen-probe-last-down"
            style={{ fontSize: 11.5, fontFamily: 'monospace', color: 'var(--text-secondary)' }}
          >
            {lastDown
              ? `마지막 누름(down): btn=${lastDown.button} | btns=${lastDown.buttons} | p=${lastDown.pressure.toFixed(2)} (이동 중 btn=-1은 정상)`
              : '마지막 누름(down): 아직 없음 (이동 중 btn=-1은 정상)'}
          </div>
          {eventLog.length > 0 && (
            <div
              id="spen-probe-log"
              style={{
                marginTop: 2,
                paddingTop: 6,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                fontSize: 11,
                fontFamily: 'monospace',
                color: 'var(--text-muted)',
              }}
            >
              {eventLog.map((entry) => (
                <div key={entry.id}>{entry.summary}</div>
              ))}
            </div>
          )}
        </div>

        <BackupCard />

        <StorageStatusCard />

        <div className="field-group">
          <span className="field-label">이미지 삽입 화질 (자동 경량화)</span>
          <div className="segmented-control" id="image-quality-selector">
            {(
              ['saving', 'standard', 'high'] as ImageQualityPreset[]
            ).map((presetKey) => {
              const spec = IMAGE_QUALITY_PRESETS[presetKey];
              return (
                <button
                  key={presetKey}
                  type="button"
                  id={`btn-img-quality-${presetKey}`}
                  className={`segmented-btn ${settings.imageQualityPreset === presetKey ? 'is-active' : ''}`}
                  style={{ flex: 1, whiteSpace: 'nowrap' }}
                  onClick={() => setImageQualityPreset(presetKey)}
                >
                  {spec.shortLabel}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            {IMAGE_QUALITY_PRESETS[settings.imageQualityPreset].description}
          </div>
        </div>

        {(() => {
          const buildClientId = getBuildGoogleClientId();
          const effectiveClientId = getConfiguredClientId(settings.googleClientId);
          const chipLabel = !googleConnected
            ? '미연결'
            : googleSessionExpired
              ? '세션 만료'
              : syncStatus === 'syncing'
                ? '동기화 중...'
                : syncStatus === 'offline'
                  ? '오프라인'
                  : syncStatus === 'error'
                    ? '동기화 오류'
                    : '연결됨';
          const chipClass = `sync-status-chip ${
            googleConnected &&
            !googleSessionExpired &&
            syncStatus !== 'error' &&
            syncStatus !== 'offline'
              ? 'is-connected'
              : googleSessionExpired || syncStatus === 'error'
                ? 'is-error'
                : syncStatus === 'offline'
                  ? 'is-offline'
                  : ''
          }`;

          return (
            <div className="sync-card">
              <div className="sync-card-head">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '7px',
                    fontSize: '13.5px',
                    fontWeight: 650,
                  }}
                >
                  <Cloud size={15} color="var(--accent)" />
                  Google Drive & Calendar 동기화
                </div>
                <span className={chipClass}>
                  {syncStatus === 'syncing' ? (
                    <RefreshCw size={12} className="sync-spin" />
                  ) : syncStatus === 'offline' ? (
                    <CloudOff size={12} />
                  ) : googleSessionExpired || syncStatus === 'error' ? (
                    <AlertCircle size={12} />
                  ) : googleConnected ? (
                    <CheckCircle2 size={12} />
                  ) : null}
                  {chipLabel}
                </span>
              </div>

              {googleConnected && googleUser && (
                <div className="sync-meta-row">
                  <span>
                    연결 계정: <strong>{googleUser.email}</strong>
                  </span>
                  <span>
                    폴더: <code>{DRIVE_ROOT_FOLDER_NAME}/</code>
                  </span>
                </div>
              )}

              <div className="field-group" style={{ gap: 5 }}>
                <label className="field-label" htmlFor="input-google-client-id">
                  Google OAuth 클라이언트 ID (웹 애플리케이션)
                </label>
                <input
                  id="input-google-client-id"
                  type="text"
                  className="text-input"
                  style={{ height: 34, fontSize: 12.5 }}
                  value={settings.googleClientId}
                  placeholder={
                    buildClientId
                      ? `빌드 기본 ID 적용 중 (${buildClientId.slice(0, 14)}...)`
                      : '예: 1234567890-xxxx.apps.googleusercontent.com'
                  }
                  onChange={(e) => setGoogleClientId(e.target.value)}
                  onBlur={(e) => setGoogleClientId(e.target.value)}
                />
              </div>

              <details className="sync-setup-details">
                <summary>Google Cloud OAuth 클라이언트 ID 발급 및 설정 안내</summary>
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
              </details>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12.5,
                  cursor: 'pointer',
                }}
              >
                <input
                  id="chk-auto-sync"
                  type="checkbox"
                  checked={settings.autoSyncEnabled}
                  onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                />
                <span>필기·페이지 변경 시 자동 증분 동기화</span>
              </label>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {!googleConnected || googleSessionExpired ? (
                  <button
                    type="button"
                    id="btn-google-connect"
                    className="btn btn-primary"
                    disabled={connectingGoogle || !effectiveClientId}
                    onClick={() => {
                      setConnectingGoogle(true);
                      void connectGoogleAccount().finally(() => setConnectingGoogle(false));
                    }}
                  >
                    {connectingGoogle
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
                    <RefreshCw
                      size={14}
                      className={syncStatus === 'syncing' ? 'sync-spin' : ''}
                    />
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
                    <LogOut size={14} /> 연결 해제
                  </button>
                )}
              </div>

              <div className="sync-meta-row">
                <span>
                  마지막 동기화:{' '}
                  {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString('ko-KR') : '기록 없음'}
                </span>
                <span>대기 변경 {pendingSyncCount}건</span>
              </div>

              {lastSyncSummary && (
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  최근 결과: {lastSyncSummary}
                </div>
              )}

              {syncError && <div className="sync-error-box">{syncError}</div>}
            </div>
          );
        })()}
        </>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setSettingsOpen(false)}
          >
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
