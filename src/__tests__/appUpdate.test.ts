import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startAppUpdates, type AppUpdateHooks } from '../utils/appUpdate.ts';

class FakeWorker extends EventTarget {
  state = 'installing';
  postMessage = vi.fn();
  go(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}
class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  update = vi.fn(async () => undefined);
}

describe('A new version of the app', () => {
  let sw: EventTarget & { controller: object | null; register: ReturnType<typeof vi.fn> };
  let reg: FakeRegistration;
  const reload = vi.fn<AppUpdateHooks['reload']>();
  const onReady = vi.fn<AppUpdateHooks['onReady']>();
  let hooks: AppUpdateHooks;

  beforeEach(() => {
    reg = new FakeRegistration();
    sw = Object.assign(new EventTarget(), { controller: {} as object | null, register: vi.fn(async () => reg) });
    reload.mockReset();
    onReady.mockReset();
    hooks = { reload, onReady, canRestartNow: () => false };
  });
  const start = () => startAppUpdates(sw as unknown as ServiceWorkerContainer, '/sw.js', '/', hooks);
  const arrive = () => {
    const worker = (reg.installing = new FakeWorker());
    reg.dispatchEvent(new Event('updatefound'));
    reg.waiting = worker;
    reg.installing = null;
    worker.go('installed');
    return worker;
  };

  it('waits until the user agrees, then starts the app again once', async () => {
    await start();
    const worker = arrive();
    expect(onReady).toHaveBeenCalledOnce();
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    onReady.mock.calls[0][0]();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    sw.dispatchEvent(new Event('controllerchange'));
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('that was already waiting is used right at the start if nothing is open', async () => {
    const worker = (reg.waiting = new FakeWorker());
    hooks.canRestartNow = () => true;
    await start();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('that arrives later never restarts the app by itself', async () => {
    hooks.canRestartNow = () => true;
    await start();
    const worker = arrive();
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('taken in another tab does not restart this one, only offers it', async () => {
    await start();
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    onReady.mock.calls[0][0]();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('is not announced on the very first visit', async () => {
    sw.controller = null;
    await start();
    arrive();
    sw.dispatchEvent(new Event('controllerchange'));
    expect(onReady).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
