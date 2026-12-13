// Service worker: the app shell is precached at install; everything else
// (art, engine, data packs) is cached on first use, so a game played once
// can be played again offline. One cache per build: the build writes its
// file list below (vite.config.ts), which changes this file and rolls out
// the update. Lists that change without a new build are network-first.
const PRECACHE = self.__PRECACHE__ || ['./']
const VERSION = self.__VERSION__ || 'dev'
const CACHE = `warmux-${VERSION}`
const NETWORK_FIRST = /(\/|index\.html|catalog\.json|packs\.json|\/rooms)$/

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('warmux-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  const put = (res) => {
    if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)) }
    return res
  }
  const cached = () => caches.match(e.request, { ignoreSearch: e.request.mode === 'navigate' })
  e.respondWith(e.request.mode === 'navigate' || NETWORK_FIRST.test(url.pathname)
    ? fetch(e.request).then(put).catch(() => cached().then((r) => r || caches.match('./')))
    : cached().then((r) => r || fetch(e.request).then(put)))
})

// An activity alert of the page (src/notify.ts), clicked: back to the game's
// window (the installed app's or the tab), else the app opened anew.
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const client = list.find((c) => c.focused) || list[0]
    return client ? client.focus() : self.clients.openWindow('./')
  }))
})
