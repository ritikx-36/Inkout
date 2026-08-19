// sw.js — InkOut service worker.
//
// Purpose: make the app shell (HTML/CSS/JS/fonts/vendor libraries/icons)
// available offline, so InkOut works with no network connection at all
// after the first visit. This is a caching layer only — it never touches,
// intercepts, or forwards the user's PDF. PDFs are loaded via the File /
// Drag-and-Drop APIs directly into memory in main.js and are never passed
// through fetch(), so they never reach this worker or any cache.
//
// Bump CACHE_VERSION whenever any shipped file changes, so clients pick up
// the new set instead of serving stale assets from a previous version.
const CACHE_VERSION = 'inkout-v4';

// Every file needed to run the app fully offline. Keep this in sync with
// index.html / privacy.html's actual script and link tags.
const APP_SHELL = [
  './',
  './index.html',
  './privacy.html',
  './manifest.json',
  './css/style.css',
  './css/privacy.css',
  './fonts/fonts.css',
  './fonts/files/ibm-plex-mono-latin-400-normal.woff2',
  './fonts/files/ibm-plex-mono-latin-500-normal.woff2',
  './fonts/files/ibm-plex-mono-latin-600-normal.woff2',
  './fonts/files/ibm-plex-sans-latin-400-normal.woff2',
  './fonts/files/ibm-plex-sans-latin-500-normal.woff2',
  './js/pdfRenderer.js',
  './js/redactionTool.js',
  './js/exporter.js',
  './js/textSearch.js',
  './js/main.js',
  './js/vendor/pdf.min.js',
  './js/vendor/pdf.worker.min.js',
  './js/vendor/pdf-lib.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

// -----------------------------------------------------------------------
// Install — pre-cache the full app shell so the very next load can be
// fully offline.
// -----------------------------------------------------------------------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// -----------------------------------------------------------------------
// Activate — drop any caches from older versions of the app.
// -----------------------------------------------------------------------
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// -----------------------------------------------------------------------
// Fetch — cache-first for the app shell, with a network fallback (useful
// during development / before the first install completes). Only handles
// GET requests for this app's own origin — anything else (there shouldn't
// be anything else, by design) is left completely alone and passed through
// untouched, never logged or inspected.
// -----------------------------------------------------------------------
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        // Only cache genuinely successful responses. Caching a 404/500
        // here would mean that failure gets served back permanently on
        // every future request for this URL — even after the real file
        // exists on the server — until CACHE_VERSION is next bumped.
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => cached);
    })
  );
});
