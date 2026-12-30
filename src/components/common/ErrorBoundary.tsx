import { Component, type ErrorInfo, type ReactNode } from 'react';
import { flushPendingPageSaves } from '../../store/useAppStore.ts';
import { reloadApp } from '../../utils/reloadApp.ts';

interface Props {
  children: ReactNode;
  /** Goes to a place that works; without it there is only 'try again' */
  onLeave?: () => void;
  leaveLabel?: string;
}

/** A part of the app that is loaded when first needed did not arrive */
const isMissingFile = (error: Error): boolean =>
  /dynamically imported module|importing a module script|preload CSS|ChunkLoadError/i.test(
    `${error.name} ${error.message}`,
  );

/** Shows what went wrong in place of a blank screen */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Screen failed', error, info.componentStack);
    void flushPendingPageSaves().catch(() => undefined);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const missing = isMissingFile(error);
    const { onLeave, leaveLabel = '서재로 가기' } = this.props;
    return (
      <div className="trouble-screen" role="alert">
        <h2>{missing ? '화면을 불러오지 못했습니다' : '화면을 표시하다 문제가 생겼습니다'}</h2>
        <p>
          {missing
            ? '인터넷 연결을 확인한 뒤 다시 시도해 주세요. 저장된 노트는 그대로 있습니다.'
            : '저장된 노트는 그대로 있습니다. 다시 열어도 같은 화면이 나오면 아래 내용을 알려 주세요.'}
        </p>
        <div className="trouble-actions">
          <button
            type="button"
            id="btn-error-retry"
            className="btn btn-primary"
            // A file that failed to load is not asked for again until the app starts again
            onClick={() => (missing ? void reloadApp() : this.setState({ error: null }))}
          >
            다시 시도
          </button>
          {onLeave && (
            <button
              type="button"
              id="btn-error-leave"
              className="btn"
              onClick={() => {
                onLeave();
                this.setState({ error: null });
              }}
            >
              {leaveLabel}
            </button>
          )}
        </div>
        {!missing && <code>{error.message}</code>}
      </div>
    );
  }
}
