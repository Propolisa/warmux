// Installable app: service worker (production builds) and the browser's
// install prompt, offered by the main menu while it is available.
import { ref, watch } from 'vue'
import { view } from './store'

// Never lag behind: look for a new build on launch, hourly and whenever the
// app comes back to the foreground; once one has taken over, reload into it
// (right away in the menus, after the match otherwise).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const sw = navigator.serviceWorker
  sw.register('sw.js').then((r) => {
    setInterval(() => r.update(), 3_600_000)
    addEventListener('visibilitychange', () => document.visibilityState === 'visible' && r.update())
  })
  if (sw.controller) sw.addEventListener('controllerchange', () =>
    watch(() => view.value !== 'game', (idle) => idle && location.reload(), { immediate: true }))
}

type InstallEvent = Event & { prompt(): Promise<void> }
export const installPrompt = ref<InstallEvent | null>(null)
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt.value = e as InstallEvent })
addEventListener('appinstalled', () => (installPrompt.value = null))

export async function install() {
  await installPrompt.value?.prompt()
  installPrompt.value = null
}
