import { useCallback, useEffect, useState } from 'react';
import { HardDrive, RefreshCw, ShieldAlert, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import {
  IMAGE_QUALITY_PRESETS,
  computeSavingsPercent,
  formatBytes,
} from '../../engine/imageOptimize.ts';
import {
  inspectStorageBreakdown,
  type BatchRecompressProgress,
  type BatchRecompressReport,
  type StorageBreakdown,
} from '../../engine/storageDiagnostics.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { ImageQualityPreset } from '../../types/schema.ts';
import {
  getStorageStatus,
  requestPersistentStorage,
  type StorageStatus,
} from '../../utils/storagePersistence.ts';
import { askConfirm } from '../../utils/askDialog.ts';

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function segmentPct(part: number, total: number): string {
  if (total <= 0 || part <= 0) return '0%';
  return `${Math.max(1.5, (part / total) * 100).toFixed(2)}%`;
}

/** Settings card: local storage usage, persistent-storage protection, breakdown, and batch image compression. */
export function StorageStatusCard() {
  const defaultPreset = useAppStore((s) => s.settings.imageQualityPreset);
  const recompressExistingImages = useAppStore((s) => s.recompressExistingImages);
  const pruneOrphanAssetsNow = useAppStore((s) => s.pruneOrphanAssetsNow);

  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [breakdown, setBreakdown] = useState<StorageBreakdown | null>(null);
  const [loadingBreakdown, setLoadingBreakdown] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const [presetOverride, setPresetOverride] = useState<{
    base: ImageQualityPreset;
    value: ImageQualityPreset;
  } | null>(null);
  const targetPreset =
    presetOverride && presetOverride.base === defaultPreset ? presetOverride.value : defaultPreset;
  const [optimizing, setOptimizing] = useState(false);
  const [progress, setProgress] = useState<BatchRecompressProgress | null>(null);
  const [lastReport, setLastReport] = useState<BatchRecompressReport | null>(null);

  const refreshDiagnostics = useCallback(async () => {
    if (!hasIndexedDb()) return;
    setLoadingBreakdown(true);
    try {
      const [nextStatus, nextBreakdown] = await Promise.all([
        getStorageStatus(),
        inspectStorageBreakdown().catch(() => null),
      ]);
      setStatus(nextStatus);
      setBreakdown(nextBreakdown);
    } finally {
      setLoadingBreakdown(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void getStorageStatus().then((s) => {
      if (alive) setStatus(s);
    });
    if (hasIndexedDb()) {
      void inspectStorageBreakdown()
        .then((b) => {
          if (alive) setBreakdown(b);
        })
        .catch(() => undefined);
    }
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

  const handlePruneOrphans = async () => {
    if (pruning || optimizing) return;
    setPruning(true);
    try {
      const removed = await pruneOrphanAssetsNow();
      await refreshDiagnostics();
      setMessage(
        removed > 0
          ? `미사용 이미지 캐시 ${removed}개를 정리했습니다.`
          : '정리할 미사용 이미지 캐시가 없습니다.',
      );
    } finally {
      setPruning(false);
    }
  };

  const handleBatchOptimize = async () => {
    if (optimizing || pruning) return;
    const spec = IMAGE_QUALITY_PRESETS[targetPreset];
    const confirmed = await askConfirm({
      title: '저장된 이미지를 모두 줄일까요?',
      message: `이미지와 내 스티커를 "${spec.label} (${spec.maxEdge}px)" 화질로 바꿉니다. 이미 가벼운 이미지는 건너뜁니다.\n원래 화질로는 되돌릴 수 없으니, 필요하면 먼저 백업해 주세요.`,
      confirmLabel: '줄이기',
      danger: true,
    });
    if (!confirmed) return;

    setOptimizing(true);
    setLastReport(null);
    setProgress({ done: 0, total: 0, optimizedCount: 0, savedBytes: 0 });
    try {
      const report = await recompressExistingImages(targetPreset, (p) => {
        setProgress(p);
      });
      setLastReport(report);
      await refreshDiagnostics();
    } catch {
      setMessage('기존 이미지 일괄 경량화 중 오류가 발생했습니다.');
    } finally {
      setOptimizing(false);
      setProgress(null);
    }
  };

  const persisted = status?.persisted;
  const usageLabel =
    status && status.usageBytes !== null
      ? `${formatBytes(status.usageBytes)}${
          status.quotaBytes ? ` / ${formatBytes(status.quotaBytes)}` : ''
        }`
      : '확인 불가';

  const hasOptimizableImages =
    !breakdown || breakdown.uniqueImageAssetCount > 0 || breakdown.customStickerCount > 0;

  return (
    <div className="field-group storage-card" id="storage-status-card">
      <div className="storage-card-head">
        <span className="field-label" style={{ margin: 0 }}>
          <HardDrive size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
          기기 저장소
        </span>
        {hasIndexedDb() && (
          <button
            type="button"
            id="btn-refresh-storage"
            className="icon-btn"
            style={{ width: 40, height: 40 }}
            disabled={loadingBreakdown || optimizing || pruning}
            onClick={() => void refreshDiagnostics()}
            title="저장소 용량 다시 계산"
            aria-label="저장소 용량 다시 계산"
          >
            <RefreshCw size={16} className={loadingBreakdown ? 'sync-spin' : ''} />
          </button>
        )}
      </div>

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
          <div
            style={{
              fontSize: 13,
              color: 'var(--text-muted)',
              fontWeight: 400,
              lineHeight: 1.45,
            }}
          >
            브라우저 전체 사용량 {usageLabel}
            <br />
            {persisted
              ? '브라우저가 공간 부족이나 장기 미사용을 이유로 노트를 지우지 않습니다.'
              : '꺼져 있으면 브라우저가 공간 부족·장기 미사용 시 노트를 지울 수 있습니다. 홈 화면 설치와 Drive 동기화를 함께 권장합니다.'}
          </div>
          {message && (
            <div style={{ fontSize: 13, marginTop: 4, color: 'var(--text-secondary)' }}>
              {message}
            </div>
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

      {breakdown && (
        <div className="storage-breakdown" id="storage-breakdown">
          <div className="storage-breakdown-head">
            <span>노트 데이터 합계</span>
            <strong>{formatBytes(breakdown.totalBytes)}</strong>
          </div>

          {breakdown.totalBytes > 0 && (
            <div className="storage-bar" role="img" aria-label="항목별 저장소 비중">
              {breakdown.pdfBytes > 0 && (
                <span
                  className="storage-bar-seg is-pdf"
                  style={{ width: segmentPct(breakdown.pdfBytes, breakdown.totalBytes) }}
                />
              )}
              {breakdown.imageAssetsBytes > 0 && (
                <span
                  className="storage-bar-seg is-image"
                  style={{ width: segmentPct(breakdown.imageAssetsBytes, breakdown.totalBytes) }}
                />
              )}
              {breakdown.customStickersBytes > 0 && (
                <span
                  className="storage-bar-seg is-sticker"
                  style={{ width: segmentPct(breakdown.customStickersBytes, breakdown.totalBytes) }}
                />
              )}
              {breakdown.inkAndMetaBytes > 0 && (
                <span
                  className="storage-bar-seg is-ink"
                  style={{ width: segmentPct(breakdown.inkAndMetaBytes, breakdown.totalBytes) }}
                />
              )}
              {breakdown.orphanAssetsBytes > 0 && (
                <span
                  className="storage-bar-seg is-orphan"
                  style={{ width: segmentPct(breakdown.orphanAssetsBytes, breakdown.totalBytes) }}
                />
              )}
            </div>
          )}

          <div className="storage-legend">
            <div className="storage-legend-item">
              <span className="storage-dot is-pdf" />
              <span>PDF 원본</span>
              <strong>{formatBytes(breakdown.pdfBytes)}</strong>
            </div>
            <div className="storage-legend-item">
              <span className="storage-dot is-image" />
              <span>
                삽입 이미지 (고유 {breakdown.uniqueImageAssetCount}개 ·{' '}
                {breakdown.totalImageReferenceCount}회 사용)
              </span>
              <strong>{formatBytes(breakdown.imageAssetsBytes)}</strong>
            </div>
            <div className="storage-legend-item">
              <span className="storage-dot is-sticker" />
              <span>커스텀 스티커 ({breakdown.customStickerCount}개)</span>
              <strong>{formatBytes(breakdown.customStickersBytes)}</strong>
            </div>
            <div className="storage-legend-item">
              <span className="storage-dot is-ink" />
              <span>필기 · 텍스트 · 기타</span>
              <strong>{formatBytes(breakdown.inkAndMetaBytes)}</strong>
            </div>
            {breakdown.orphanAssetsCount > 0 && (
              <div className="storage-legend-item is-orphan-row">
                <span className="storage-dot is-orphan" />
                <span>미사용 캐시 ({breakdown.orphanAssetsCount}개)</span>
                <strong>{formatBytes(breakdown.orphanAssetsBytes)}</strong>
              </div>
            )}
          </div>

          {breakdown.orphanAssetsCount > 0 && (
            <button
              type="button"
              id="btn-prune-orphan-assets"
              className="btn storage-prune-btn"
              disabled={pruning || optimizing}
              onClick={() => void handlePruneOrphans()}
            >
              <Trash2 size={13} />
              {pruning
                ? '정리 중...'
                : `미사용 이미지 ${breakdown.orphanAssetsCount}개 즉시 정리 (${formatBytes(breakdown.orphanAssetsBytes)} 확보)`}
            </button>
          )}

          {breakdown.notebooks.length > 0 && (
            <details className="storage-nb-details">
              <summary>노트별 용량 상세 보기 ({breakdown.notebooks.length}개)</summary>
              <div className="storage-nb-list">
                {breakdown.notebooks.map((nb) => (
                  <div key={nb.notebookId} className="storage-nb-row">
                    <div className="storage-nb-info">
                      <span className="storage-nb-title">
                        {nb.title}
                        {nb.trashed && <span className="storage-nb-trashed"> (휴지통)</span>}
                      </span>
                      <span className="storage-nb-meta">
                        PDF {formatBytes(nb.pdfBytes)} · 이미지 {nb.imageCount}장 (
                        {formatBytes(nb.imageBytes)}) · 필기 {formatBytes(nb.inkAndMetaBytes)}
                      </span>
                    </div>
                    <strong className="storage-nb-size">{formatBytes(nb.totalBytes)}</strong>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div className="storage-batch-box" id="batch-image-optimize">
            <div className="storage-batch-head">
              <Sparkles size={14} color="var(--accent)" />
              <strong>기존 이미지 일괄 경량화</strong>
            </div>
            <div className="storage-batch-desc">
              이미 삽입된 사진과 커스텀 스티커를 선택한 화질로 다시 압축합니다. 중복 이미지는 1회만
              처리하며, 이미 가벼운 항목은 건너뜁니다.
            </div>
            <div className="segmented-control" aria-label="일괄 경량화 목표 화질">
              {(['saving', 'standard', 'high'] as ImageQualityPreset[]).map((presetKey) => (
                <button
                  key={presetKey}
                  type="button"
                  id={`btn-batch-quality-${presetKey}`}
                  className={`segmented-btn ${targetPreset === presetKey ? 'is-active' : ''}`}
                  style={{ flex: 1, whiteSpace: 'nowrap' }}
                  disabled={optimizing}
                  onClick={() => setPresetOverride({ base: defaultPreset, value: presetKey })}
                >
                  {IMAGE_QUALITY_PRESETS[presetKey].shortLabel}
                </button>
              ))}
            </div>
            <button
              type="button"
              id="btn-batch-optimize-images"
              className="btn"
              disabled={optimizing || pruning || !hasOptimizableImages}
              onClick={() => void handleBatchOptimize()}
            >
              {optimizing
                ? `경량화 중... ${progress ? `${progress.done} / ${progress.total}` : ''}`
                : '기존 이미지 일괄 경량화 실행'}
            </button>

            {optimizing && progress && progress.total > 0 && (
              <div className="storage-progress-track" aria-live="polite">
                <div
                  className="storage-progress-fill"
                  style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
                />
              </div>
            )}

            {lastReport && (
              <div className="storage-result-banner" id="batch-optimize-result" role="status">
                {lastReport.optimizedCount > 0
                  ? `이미지 ${lastReport.optimizedCount}개 경량화 완료: ${formatBytes(lastReport.beforeBytes)} → ${formatBytes(lastReport.afterBytes)} (${computeSavingsPercent(lastReport.beforeBytes, lastReport.afterBytes)}% 절감, 페이지 ${lastReport.updatedPagesCount}개·스티커 ${lastReport.updatedStickersCount}개 반영${lastReport.failedCount > 0 ? `, 실패 ${lastReport.failedCount}개` : ''})`
                  : lastReport.failedCount > 0
                    ? `경량화할 항목이 없었습니다. (실패 ${lastReport.failedCount}개)`
                    : '이미 선택된 화질 수준으로 최적화되어 있어 변경된 이미지가 없습니다.'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
