/*
 * Loaded by the service worker (vite.config.ts). A new version waits until the user agrees, but
 * versions before that rule cannot ask: they would stay for ever. The app leaves a mark once it can
 * ask (src/utils/appUpdate.ts); without the mark, the new version takes over at once as before.
 */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.has('syncote-asks-first:' + self.registration.scope).then((asks) => {
      if (!asks) return self.skipWaiting();
    }),
  );
});
