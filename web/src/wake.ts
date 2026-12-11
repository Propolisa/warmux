// Keeps the screen on while the page is shown ("Keep the screen awake?", on by
// default): a phone would otherwise dim and lock while waiting for a turn. The
// browser drops the lock whenever the page is hidden, so it is asked again on return.
import { watch } from 'vue'
import { onLifecycle } from './lifecycle'
import { settings } from './store'

let lock: Promise<WakeLockSentinel | null> | null = null

function hold() {
  if (!settings.awake || lock || document.hidden || !navigator.wakeLock) return
  lock = navigator.wakeLock.request('screen').then((l) => {
    l.addEventListener('release', () => (lock = null))
    return l
  }, () => (lock = null)) // refused for now (battery saver): asked again on return
}

watch(() => settings.awake, (on) => (on ? hold() : lock?.then((l) => l?.release())))
onLifecycle({ hide() {}, show: hold })
hold()
