import { useEffect, useRef, useState, type FormEvent } from 'react';
import { cancelAsk, useAskDialog, type AskRequest } from '../../utils/askDialog.ts';

/** The app's own confirm and name dialogs; asked with askConfirm / askText */
export function AskDialog() {
  const request = useAskDialog((s) => s.request);
  return request && <AskCard key={request.id} request={request} />;
}

function AskCard({ request }: { request: AskRequest }) {
  const initial = request.kind === 'text' ? (request.initial ?? '') : '';
  const [text, setText] = useState(initial);
  const card = useRef<HTMLDivElement>(null);
  const danger = request.kind === 'confirm' && request.danger;
  const blocked = request.kind === 'text' && !request.allowEmpty && !text.trim();

  // Where the user starts: the name to change, or the harmless button
  useEffect(() => {
    const before = document.activeElement;
    const first = card.current?.querySelector<HTMLElement>('[data-first]');
    first?.focus();
    if (first instanceof HTMLInputElement) first.select();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // Keys stay in this dialog: the page, a drawer or the settings behind it must not act on them
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelAsk();
      } else if (e.key === 'Tab') {
        const stops = [...(card.current?.querySelectorAll<HTMLElement>('input, button:not(:disabled)') ?? [])];
        const at = stops.indexOf(document.activeElement as HTMLElement);
        const next = at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length;
        e.preventDefault();
        stops[next]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    useAskDialog.setState({ request: null });
    if (request.kind === 'confirm') request.answer(true);
    else request.answer(text.trim());
  };

  return (
    <div
      className="modal-backdrop ask-backdrop"
      // A tap beside the dialog must not throw away what was typed
      onClick={(e) => e.target === e.currentTarget && text === initial && cancelAsk()}
    >
      <div
        ref={card}
        className="modal-card ask-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ask-title"
        aria-describedby={request.message ? 'ask-message' : undefined}
      >
        <form onSubmit={submit}>
          <h2 id="ask-title" className="modal-title">
            {request.title}
          </h2>
          {request.message && (
            <p id="ask-message" className="ask-message">
              {request.message}
            </p>
          )}
          {request.kind === 'text' && (
            <input
              data-first
              className="text-input"
              aria-labelledby="ask-title"
              autoComplete="off"
              enterKeyHint="done"
              value={text}
              placeholder={request.placeholder}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <div className="ask-actions">
            <button type="button" className="btn" data-first={danger || undefined} onClick={cancelAsk}>
              취소
            </button>
            <button
              type="submit"
              className={`btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`}
              data-first={(request.kind === 'confirm' && !danger) || undefined}
              disabled={blocked}
            >
              {request.confirmLabel ?? '확인'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
