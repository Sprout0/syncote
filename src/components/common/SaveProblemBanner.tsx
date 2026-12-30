import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore.ts';

/** Shown for as long as something written is not saved */
export function SaveProblemBanner() {
  const problem = useAppStore((s) => s.saveProblem);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const retryFailedSaves = useAppStore((s) => s.retryFailedSaves);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const [trying, setTrying] = useState(false);
  if (!problem || settingsOpen) return null;

  return (
    <div className="save-problem" role="alert">
      <div>
        <strong>{problem === 'full' ? '저장 공간이 부족해 저장하지 못했습니다' : '방금 쓴 내용을 저장하지 못했습니다'}</strong>
        <p>
          {problem === 'full' ? '기기에 공간을 만들면 이어서 저장됩니다.' : '자동으로 다시 시도하고 있습니다.'} 그때까지 앱을
          닫지 마세요.
        </p>
      </div>
      <div className="save-problem-actions">
        <button
          type="button"
          id="btn-retry-save"
          disabled={trying}
          onClick={() => {
            setTrying(true);
            void retryFailedSaves().finally(() => setTrying(false));
          }}
        >
          다시 시도
        </button>
        {problem === 'full' && (
          <button type="button" id="btn-save-problem-storage" onClick={() => openSettingsTab('storage')}>
            저장 공간 보기
          </button>
        )}
      </div>
    </div>
  );
}
