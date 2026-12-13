import { useEffect, useState } from 'react';
import { HardDrive, ShieldCheck, ShieldAlert } from 'lucide-react';
import { formatBytes } from '../../engine/imageOptimize.ts';
import {
  getStorageStatus,
  requestPersistentStorage,
  type StorageStatus,
} from '../../utils/storagePersistence.ts';

/** Settings card: local storage usage + persistent-storage (eviction protection) state. */
export function StorageStatusCard() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void getStorageStatus().then((s) => {
      if (alive) setStatus(s);
    });
    return () => {
      alive = false;
    };
  }, []);

  const handleRequest = async () => {
    setRequesting(true);
    const result = await requestPersistentStorage();
    setStatus(await getStorageStatus());
    setRequesting(false);
    setMessage(
      result === 'granted'
        ? '영구 보존이 켜졌습니다.'
        : result === 'unsupported'
          ? '이 브라우저는 영구 보존 요청을 지원하지 않습니다.'
          : '브라우저가 요청을 보류했습니다. 홈 화면에 앱을 설치한 뒤 다시 시도해 주세요.',
    );
  };

  const persisted = status?.persisted;
  const usageLabel =
    status && status.usageBytes !== null
      ? `${formatBytes(status.usageBytes)}${
          status.quotaBytes ? ` / ${formatBytes(status.quotaBytes)}` : ''
        }`
      : '확인 불가';

  return (
    <div className="field-group" id="storage-status-card">
      <span className="field-label">
        <HardDrive size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
        기기 저장소
      </span>
      <div className="tool-popover-row" style={{ alignItems: 'flex-start', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div
            id="storage-persist-state"
            style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 600 }}
          >
            {persisted ? (
              <ShieldCheck size={14} color="#0f766e" />
            ) : (
              <ShieldAlert size={14} color="#b45309" />
            )}
            {persisted === null || persisted === undefined
              ? '영구 보존 상태 확인 불가'
              : persisted
                ? '영구 보존 켜짐'
                : '영구 보존 꺼짐'}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400, lineHeight: 1.45 }}>
            사용량 {usageLabel}
            <br />
            {persisted
              ? '브라우저가 공간 부족이나 장기 미사용을 이유로 노트를 지우지 않습니다.'
              : '꺼져 있으면 브라우저가 공간 부족·장기 미사용 시 노트를 지울 수 있습니다. 홈 화면 설치와 Drive 동기화를 함께 권장합니다.'}
          </div>
          {message && (
            <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--text-secondary)' }}>{message}</div>
          )}
        </div>
        {!persisted && (
          <button
            type="button"
            id="btn-request-persist"
            className="btn"
            style={{ flexShrink: 0 }}
            disabled={requesting}
            onClick={() => void handleRequest()}
          >
            영구 보존 요청
          </button>
        )}
      </div>
    </div>
  );
}
