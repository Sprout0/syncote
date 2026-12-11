import { Cloud, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { ThemeMode, ToolbarDock } from '../../types/schema.ts';

export function SettingsModal() {
  const {
    settings,
    setSettingsOpen,
    setThemeMode,
    setToolbarDock,
    setPalmRejection,
    setPdfNightMode,
  } = useAppStore();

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

        <div className="tool-popover-row">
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
        </div>

        <div className="tool-popover-row">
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
        </div>

        <div
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-surface-elevated)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              fontSize: '13px',
              fontWeight: 650,
            }}
          >
            <Cloud size={15} color="var(--accent)" />
            Google Drive 동기화 (Milestone 3 준비 완료)
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            현재 모든 노트와 필기는 브라우저 IndexedDB에 로컬 우선 저장되며, 페이지별
            정규화 JSON(`Syncote/` 호환 스키마) 구조로 기록되어 추후 구글 드라이브
            증분 동기화 및 캘린더 패널과 바로 연결됩니다.
          </div>
        </div>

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
