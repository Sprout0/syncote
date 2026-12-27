import { useRef, useState } from 'react';

interface PageNumberJumpProps {
  /** 1-based page number */
  current: number;
  total: number;
  onJump: (pageNumber: number) => void;
}

/** "29 / 86" in the bottom bar; tap it to type a page number */
export function PageNumberJump({ current, total, onJump }: PageNumberJumpProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const doneRef = useRef(false);

  if (!editing) {
    return (
      <button
        type="button"
        className="hud-page-label"
        id="hud-page-indicator"
        onClick={() => {
          doneRef.current = false;
          setValue('');
          setEditing(true);
        }}
        title="눌러서 페이지 번호로 이동"
      >
        {current} / {total}
      </button>
    );
  }

  // Enter also blurs the field: only the first of the two counts
  const finish = (jump: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    setEditing(false);
    const page = Number.parseInt(value, 10);
    if (!jump || !Number.isFinite(page)) return;
    const target = Math.max(1, Math.min(total, page));
    if (target !== current) onJump(target);
  };

  return (
    <span className="hud-page-label hud-page-jump">
      <input
        id="input-page-jump"
        type="text"
        inputMode="numeric"
        enterKeyHint="go"
        autoComplete="off"
        autoFocus
        value={value}
        placeholder={String(current)}
        aria-label={`이동할 페이지 번호 (1~${total})`}
        onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(true);
          if (e.key === 'Escape') finish(false);
        }}
        onBlur={() => finish(true)}
      />{' '}
      / {total}
    </span>
  );
}
