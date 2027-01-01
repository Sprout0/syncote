import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error the types of Node are not installed
import { readFileSync, readdirSync } from 'node:fs';
import { AskDialog } from '../components/common/AskDialog.tsx';
import { askConfirm, askText } from '../utils/askDialog.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root.render(<><button id="before">앞</button><AskDialog /></>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
const settle = () => act(async () => void (await Promise.resolve()));
const click = async (el: Element) => {
  act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
  await settle();
};
const key = async (k: string, extra = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra });
  act(() => void (document.activeElement ?? document.body).dispatchEvent(e));
  await settle();
  return e;
};
const type = (value: string) => {
  const input = dialog()!.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
function open<T>(ask: () => Promise<T>) {
  const answer = vi.fn<(v: T) => void>();
  act(() => void ask().then(answer));
  return answer;
}
const remove = { title: '노트를 영구 삭제할까요?', message: '복구할 수 없습니다.', confirmLabel: '영구 삭제', danger: true };

describe('앱 확인 창', () => {
  it('묻는 말과 설명, 하는 일을 적은 단추를 보여 주고 누른 대로 답한다', async () => {
    const answer = open(() => askConfirm(remove));
    expect(dialog()!.textContent).toContain('노트를 영구 삭제할까요?');
    expect(dialog()!.textContent).toContain('복구할 수 없습니다.');
    await click(button('영구 삭제'));
    expect(answer).toHaveBeenCalledWith(true);
    expect(dialog()).toBeNull();
    const second = open(() => askConfirm(remove));
    await click(button('취소'));
    expect(second).toHaveBeenCalledWith(false);
  });

  it('Esc와 바깥 누르기는 취소이고, 뒤에 있는 창에는 키가 가지 않는다', async () => {
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    window.addEventListener('keydown', behind);
    const answer = open(() => askConfirm(remove));
    await key('Escape');
    expect(answer).toHaveBeenCalledWith(false);
    const second = open(() => askConfirm(remove));
    await key('ArrowRight');
    await click(host.querySelector('.ask-backdrop')!);
    expect(second).toHaveBeenCalledWith(false);
    expect(behind).not.toHaveBeenCalled();
    await key('Escape');
    expect(behind).toHaveBeenCalled();
    document.removeEventListener('keydown', behind);
    window.removeEventListener('keydown', behind);
  });

  it('지우는 일은 취소에, 나머지는 확인에 먼저 놓이고 Tab은 창 안을 돈다', async () => {
    host.querySelector<HTMLElement>('#before')!.focus();
    open(() => askConfirm(remove));
    expect(document.activeElement).toBe(button('취소'));
    await key('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(button('영구 삭제'));
    await key('Tab');
    expect(document.activeElement).toBe(button('취소'));
    await key('Escape');
    expect(document.activeElement?.id).toBe('before');
    open(() => askConfirm({ title: '합칠까요?', confirmLabel: '합치기' }));
    expect(document.activeElement).toBe(button('합치기'));
  });

  it('이름을 묻고 앞뒤 빈칸을 뺀 글로 답한다. 비어 있으면 저장할 수 없다', async () => {
    const answer = open(() => askText({ title: '노트 이름', initial: '일기', confirmLabel: '저장' }));
    const input = dialog()!.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['일기', 0, 2]);
    type('   ');
    expect(button('저장')).toHaveProperty('disabled', true);
    type(' 새 일기 ');
    act(() => dialog()!.querySelector('form')!.requestSubmit());
    await settle();
    expect(answer).toHaveBeenCalledWith('새 일기');
    const second = open(() => askText({ title: '노트 이름', initial: '일기' }));
    await click(button('취소'));
    expect(second).toHaveBeenCalledWith(null);
  });

  it('비워도 되는 질문은 빈 글로 답할 수 있다', async () => {
    const answer = open(() => askText({ title: '태그', initial: '여행', allowEmpty: true, confirmLabel: '저장' }));
    type('');
    await click(button('저장'));
    expect(answer).toHaveBeenCalledWith('');
  });

  it('쓰던 글이 있으면 바깥을 눌러도 닫히지 않고, 한글 조합 중 Esc는 창을 닫지 않는다', async () => {
    const answer = open(() => askText({ title: '노트 이름', initial: '일기' }));
    type('여행 일');
    await click(host.querySelector('.ask-backdrop')!);
    await key('Escape', { isComposing: true });
    expect(answer).not.toHaveBeenCalled();
    await key('Escape');
    expect(answer).toHaveBeenCalledWith(null);
  });

  it('새 질문이 오면 앞 질문은 취소로 끝난다', async () => {
    const first = open(() => askConfirm(remove));
    const second = open(() => askConfirm({ title: '폴더를 삭제할까요?' }));
    await settle();
    expect(first).toHaveBeenCalledWith(false);
    expect(dialog()!.textContent).toContain('폴더를 삭제할까요?');
    expect(second).not.toHaveBeenCalled();
  });

  it('앱 어디에도 브라우저 기본 창이 남아 있지 않다', () => {
    const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => /\bwindow\.(confirm|prompt|alert)\(/.test(readFileSync(`src/${f}`, 'utf8') as string))).toEqual([]);
  });
});
