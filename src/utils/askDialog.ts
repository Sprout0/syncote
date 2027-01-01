import { create } from 'zustand';

interface AskBase {
  /** The question itself */
  title: string;
  /** What happens then; line breaks are kept */
  message?: string;
  /** What the button does, as a verb */
  confirmLabel?: string;
}

export interface AskConfirmOptions extends AskBase {
  /** Something is deleted or cannot be undone */
  danger?: boolean;
}

export interface AskTextOptions extends AskBase {
  initial?: string;
  placeholder?: string;
  /** An empty answer is an answer, too */
  allowEmpty?: boolean;
}

export type AskRequest = { id: number } & (
  | ({ kind: 'confirm'; answer: (value: boolean) => void } & AskConfirmOptions)
  | ({ kind: 'text'; answer: (value: string | null) => void } & AskTextOptions)
);

/** The question on the screen (AskDialog shows it) */
export const useAskDialog = create<{ request: AskRequest | null }>(() => ({ request: null }));

let lastId = 0;

/** Leaves the question without an answer */
export function cancelAsk(): void {
  const { request } = useAskDialog.getState();
  if (!request) return;
  useAskDialog.setState({ request: null });
  if (request.kind === 'confirm') request.answer(false);
  else request.answer(null);
}

/** In place of window.confirm: true when the user agrees */
export function askConfirm(options: AskConfirmOptions): Promise<boolean> {
  cancelAsk();
  return new Promise((answer) => {
    useAskDialog.setState({ request: { ...options, kind: 'confirm', id: (lastId += 1), answer } });
  });
}

/** In place of window.prompt: the trimmed text, null when cancelled */
export function askText(options: AskTextOptions): Promise<string | null> {
  cancelAsk();
  return new Promise((answer) => {
    useAskDialog.setState({ request: { ...options, kind: 'text', id: (lastId += 1), answer } });
  });
}
