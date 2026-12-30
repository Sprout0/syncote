import { useState } from 'react';
import { Check } from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore.ts';
import { SPEN_ACTIONS, spenActionLabel } from './labels.ts';
import { OpenRow, SwitchRow } from './SettingsRow.tsx';
import { SPenTester } from './SPenTester.tsx';

export function PenSettings() {
  const { settings, setPalmRejection, setShapeSnapEnabled, setScribbleEraseEnabled, setSPenButtonAction } =
    useAppStore();
  const [open, setOpen] = useState<'action' | 'test' | null>(null);
  const toggle = (row: 'action' | 'test') => setOpen((v) => (v === row ? null : row));

  return (
    <div className="settings-group">
      <SwitchRow
        id="toggle-palm"
        title="펜으로만 쓰기"
        hint="손가락은 화면을 넘기는 데만 씁니다"
        checked={settings.palmRejection}
        onChange={setPalmRejection}
      />
      <SwitchRow
        id="toggle-shape-snap"
        title="도형 자동 보정"
        hint="그린 뒤 끝에서 잠깐 멈추면 반듯하게"
        checked={settings.shapeSnapEnabled}
        onChange={setShapeSnapEnabled}
      />
      <SwitchRow
        id="toggle-scribble-erase"
        title="문질러 지우기"
        hint="글씨 위를 지그재그로 문지르면 지워짐"
        checked={settings.scribbleEraseEnabled}
        onChange={setScribbleEraseEnabled}
      />
      <OpenRow
        id="btn-spen-action"
        title="S펜 옆 버튼"
        hint="갤럭시 탭에서 버튼을 눌렀을 때"
        value={spenActionLabel(settings.sPenButtonAction)}
        open={open === 'action'}
        onToggle={() => toggle('action')}
      >
        <div id="spen-action-selector" role="group" aria-label="S펜 옆 버튼">
          {SPEN_ACTIONS.map((opt) => {
            const active = settings.sPenButtonAction === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`settings-option ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setSPenButtonAction(opt.value)}
              >
                <span className="settings-row-text">
                  <strong>{opt.label}</strong>
                  <span>{opt.hint}</span>
                </span>
                {active && <Check size={18} />}
              </button>
            );
          })}
        </div>
      </OpenRow>
      <OpenRow
        id="btn-spen-test"
        title="S펜 버튼 시험하기"
        hint="버튼 신호가 들어오는지 확인"
        open={open === 'test'}
        onToggle={() => toggle('test')}
      >
        <SPenTester />
      </OpenRow>
    </div>
  );
}
