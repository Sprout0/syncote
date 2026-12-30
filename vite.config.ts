import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const base = process.env.VITE_BASE_PATH || '/';
// 'beta' builds are deployed under <base>beta/ next to the stable app (see deploy workflow)
const isBeta = process.env.VITE_APP_CHANNEL === 'beta';

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      // A new version waits until the user agrees (src/utils/appUpdate.ts registers it)
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        id: base,
        name: isBeta ? 'Syncote Beta — 테스트 버전' : 'Syncote — PDF 필기 & 디지털 다이어리',
        short_name: isBeta ? 'Syncote β' : 'Syncote',
        description: '로컬 우선 크로스 플랫폼 PDF 필기 & 디지털 다이어리',
        theme_color: '#1e293b',
        background_color: '#f4f2ee',
        display: 'standalone',
        orientation: 'any',
        start_url: base,
        scope: base,
        shortcuts: [
          {
            name: '빠른 메모',
            url: `${base}?quick-memo`,
            icons: [{ src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        importScripts: ['sw-handover.js'],
        clientsClaim: true,
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,svg,png,mjs,wasm,woff2}'],
        // The stable app's service worker must never answer navigations of the beta app
        // that lives in the beta/ sub-folder of the same origin.
        navigateFallbackDenylist: isBeta ? [] : [/\/beta\//],
      },
    }),
  ],
});
