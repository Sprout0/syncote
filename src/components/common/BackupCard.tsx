import { useEffect, useRef, useState } from 'react';
import { Archive, Download, Upload } from 'lucide-react';
import {
  createBackup,
  getLastBackupAt,
  markBackupMade,
  readBackup,
  restoreBackup,
  summarizeBackup,
  type BackupFile,
  type BackupSummary,
} from '../../db/backup.ts';
import { flushPendingPageSaves, useAppStore } from '../../store/useAppStore.ts';
import { formatBytes } from '../../engine/imageOptimize.ts';
import { getTodayDateKey } from '../../utils/pageOps.ts';
import { downloadFile } from '../../utils/saveFile.ts';

const formatDate = (at: number) =>
  new Date(at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

/** Settings card: all notes in one file, and back */
export function BackupCard() {
  const reloadLibrary = useAppStore((s) => s.reloadLibrary);
  const deviceIsEmpty = useAppStore((s) => s.notebooks.length === 0);
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ file: BackupFile; summary: BackupSummary } | null>(null);
  const [copyExisting, setCopyExisting] = useState(false);
  const [withSettings, setWithSettings] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void getLastBackupAt()
      .then((at) => alive && setLastAt(at))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const run = async (label: string, job: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(label);
    setMessage(null);
    try {
      setMessage(await job());
    } catch (err) {
      const text = err instanceof Error && /[가-힣]/.test(err.message) ? err.message : null;
      setMessage(text ?? '작업을 마치지 못했습니다. 저장 공간을 확인한 뒤 다시 시도해 주세요.');
    } finally {
      setBusy(null);
    }
  };

  const handleBackup = () =>
    run('백업 파일 만드는 중...', async () => {
      await flushPendingPageSaves();
      const { blob, notebooks } = await createBackup();
      downloadFile(blob, `Syncote-backup-${getTodayDateKey()}.syncote`);
      const now = Date.now();
      await markBackupMade(now);
      setLastAt(now);
      return `노트 ${notebooks}개를 백업 파일(${formatBytes(blob.size)})로 저장했습니다. 다른 기기나 클라우드에도 옮겨 두세요.`;
    });

  const handlePick = (file: File) =>
    run('백업 파일 확인 중...', async () => {
      setPicked(null);
      const backup = await readBackup(file);
      setPicked({ file: backup, summary: await summarizeBackup(backup) });
      setCopyExisting(false);
      setWithSettings(deviceIsEmpty);
      return null;
    });

  const handleRestore = () =>
    run('복원하는 중...', async () => {
      if (!picked) return null;
      await flushPendingPageSaves();
      try {
        const r = await restoreBackup(
          picked.file,
          { copyExisting, settings: withSettings },
          (done, total) => setBusy(`복원하는 중... (${done + 1}/${total})`),
        );
        setPicked(null);
        const parts = [
          r.added > 0 && `노트 ${r.added}개를 복원했습니다.`,
          r.copied > 0 && `${r.copied}개는 '(백업)' 사본으로 추가했습니다.`,
          r.skipped > 0 && `이미 있는 ${r.skipped}개는 그대로 두었습니다.`,
        ].filter(Boolean);
        return parts.join(' ') || '백업에 노트가 없습니다.';
      } finally {
        await reloadLibrary(); // also after an error: notebooks restored so far are complete
      }
    });

  return (
    <div className="field-group storage-card" id="backup-card">
      <div className="storage-card-head">
        <span className="field-label" style={{ margin: 0 }}>
          <Archive size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
          전체 백업
        </span>
        <span className="backup-last">
          {lastAt ? `마지막 백업 ${formatDate(lastAt)}` : '아직 백업한 적 없음'}
        </span>
      </div>
      <p className="backup-help">
        노트·필기·PDF·이미지·스티커·설정을 파일 하나로 저장합니다. 복원해도 이 기기에 있는 노트는
        지워지거나 바뀌지 않습니다.
      </p>
      <div className="backup-actions">
        <button
          type="button"
          id="btn-backup-create"
          className="btn"
          disabled={Boolean(busy)}
          onClick={() => void handleBackup()}
        >
          <Download size={14} /> 백업 파일 만들기
        </button>
        <button
          type="button"
          id="btn-backup-pick"
          className="btn"
          disabled={Boolean(busy)}
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={14} /> 백업에서 복원
        </button>
        {/* No `accept`: tablets grey out files whose extension they don't know */}
        <input
          ref={inputRef}
          id="input-backup-file"
          type="file"
          className="sr-only"
          aria-label="백업 파일 선택"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handlePick(file);
          }}
        />
      </div>

      {picked && (
        <div className="backup-restore" id="backup-restore">
          <strong>
            {formatDate(picked.summary.createdAt)} 백업 · 노트 {picked.summary.notebooks}개
          </strong>
          {picked.summary.existing > 0 && (
            <label className="tool-popover-row">
              <span>
                이 기기에 있는 노트 {picked.summary.existing}개도 &lsquo;(백업)&rsquo; 사본으로 추가
              </span>
              <input
                type="checkbox"
                id="check-backup-copy"
                checked={copyExisting}
                onChange={(e) => setCopyExisting(e.target.checked)}
              />
            </label>
          )}
          <label className="tool-popover-row">
            <span>펜·툴바 등 설정도 백업 내용으로 바꾸기</span>
            <input
              type="checkbox"
              id="check-backup-settings"
              checked={withSettings}
              onChange={(e) => setWithSettings(e.target.checked)}
            />
          </label>
          <div className="backup-actions">
            <button
              type="button"
              id="btn-backup-restore"
              className="btn btn-primary"
              disabled={Boolean(busy)}
              onClick={() => void handleRestore()}
            >
              복원
            </button>
            <button
              type="button"
              className="btn"
              disabled={Boolean(busy)}
              onClick={() => setPicked(null)}
            >
              취소
            </button>
          </div>
        </div>
      )}

      {(busy ?? message) && (
        <div className="backup-help" role="status" id="backup-message">
          {busy ?? message}
        </div>
      )}
    </div>
  );
}
