// Installable app: service worker (production builds) and the browser's
// install prompt, offered by the main menu while it is available.
import { ref } from 'vue'

if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js')

type InstallEvent = Event & { prompt(): Promise<void> }
export const installPrompt = ref<InstallEvent | null>(null)
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt.value = e as InstallEvent })
addEventListener('appinstalled', () => (installPrompt.value = null))

export async function install() {
  await installPrompt.value?.prompt()
  installPrompt.value = null
}
