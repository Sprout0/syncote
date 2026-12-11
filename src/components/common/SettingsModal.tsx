import { useState } from 'react';
import { Cloud, PenTool, X } from 'lucide-react';
import { isSPenSideButtonEraser } from '../../engine/gestures.ts';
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
    setShapeSnapEnabled,
  } = useAppStore();

  const [penProbe, setPenProbe] = useState<{
    pointerType: string;
    button: number;
    buttons: number;
    eraserDetected: boolean;
  } | null>(null);

  const inspectPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const native = e.nativeEvent;
    setPenProbe({
      pointerType: native.pointerType || 'unknown',
      button: native.button,
      buttons: native.buttons,
      eraserDetected: isSPenSideButtonEraser(native),
    });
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

        {/* S Pen Side Button Signal Probe */}
        <div
          id="spen-signal-tester"
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={inspectPointer}
          onPointerMove={(e) => {
            if (e.buttons > 0 || e.pointerType === 'pen') inspectPointer(e);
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
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 650 }}>
            <PenTool size={14} color="var(--accent)" />
            S펜 지우개 버튼 테스트 영역
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            갤럭시 탭에서 S펜 측면 버튼을 누른 채 이 박스를 터치·드래그하면 신호가 표시됩니다.
          </div>
          <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--text-primary)' }}>
            {penProbe
              ? `type=${penProbe.pointerType} | btn=${penProbe.button} | btns=${penProbe.buttons} | ${
                  penProbe.eraserDetected ? '지우개 감지됨 ✓' : '일반 펜/터치'
                }`
              : '여기를 터치하거나 S펜 버튼으로 눌러 테스트하세요'}
          </div>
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
            Google Drive 동기화 (Milestone 3 예정)
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            현재 모든 노트·필기·텍스트·이미지·스티커·테이프는 브라우저 IndexedDB에
            `Syncote/` 호환 구조로 저장되며, 다음 단계에서 구글 드라이브 증분 동기화 및
            캘린더 패널이 연결됩니다.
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
