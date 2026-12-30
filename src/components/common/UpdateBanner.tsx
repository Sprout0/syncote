import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore.ts';

/** Offers a new version in the library only, where a restart interrupts nothing */
export function UpdateBanner() {
  const applyUpdate = useAppStore((s) => s.applyUpdate);
  const hidden = useAppStore((s) => Boolean(s.activeNotebookId || s.settingsOpen || s.saveProblem));
  const [later, setLater] = useState(false);
  const [starting, setStarting] = useState(false);
  if (!applyUpdate || hidden || later) return null;

  return (
    <div className="update-banner" role="status">
      <span>새 버전이 준비됐습니다</span>
      <button
        type="button"
        id="btn-apply-update"
        disabled={starting}
        onClick={() => {
          setStarting(true);
          applyUpdate();
        }}
      >
        {starting ? '여는 중...' : '지금 바꾸기'}
      </button>
      <button type="button" id="btn-update-later" onClick={() => setLater(true)}>
        나중에
      </button>
    </div>
  );
}
