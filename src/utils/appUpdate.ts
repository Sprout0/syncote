export interface AppUpdateHooks {
  /** A new version can be used: `apply` starts the app again with it */
  onReady: (apply: () => void) => void;
  /** Asked once at the start: is there nothing on the screen that a restart would interrupt? */
  canRestartNow: () => boolean;
  reload: () => void;
}

/** How often an app that stays open looks for a new version */
const CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * Keeps the app usable offline and brings in new versions without interrupting anyone: a new
 * version is downloaded in the background and waits. The running version keeps all of its files
 * until then.
 */
export async function startAppUpdates(
  container: ServiceWorkerContainer,
  scriptUrl: string,
  scope: string,
  hooks: AppUpdateHooks,
): Promise<void> {
  // On the first visit there is no older version to replace
  let hasOlderVersion = Boolean(container.controller);
  let registration: ServiceWorkerRegistration | null = null;
  let agreed = false;
  let reloading = false;

  const reloadOnce = () => {
    if (reloading) return;
    reloading = true;
    hooks.reload();
  };
  const apply = () => {
    agreed = true;
    const waiting = registration?.waiting;
    // Without one, another tab has already switched to the new version
    if (waiting) waiting.postMessage({ type: 'SKIP_WAITING' });
    else reloadOnce();
  };

  container.addEventListener('controllerchange', () => {
    if (!hasOlderVersion) {
      hasOlderVersion = true;
      return;
    }
    if (agreed) reloadOnce();
    else hooks.onReady(apply);
  });

  registration = await container.register(scriptUrl, { scope });
  const reg = registration;
  // See public/sw-handover.js
  if (typeof caches !== 'undefined') void caches.open(`syncote-asks-first:${reg.scope}`).catch(() => undefined);

  if (reg.waiting && hasOlderVersion) {
    if (hooks.canRestartNow()) apply();
    else hooks.onReady(apply);
  }
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && hasOlderVersion) hooks.onReady(apply);
    });
  });

  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < CHECK_EVERY_MS) return;
    lastCheck = Date.now();
    void reg.update().catch(() => undefined);
  });
}
