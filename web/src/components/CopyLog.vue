<script setup lang="ts">
// "Copy log": the session's log (log.ts) for a bug report, after what helps
// to read it (build, browser, relay, touch), its secrets hidden. If the
// clipboard is out of reach, the text is shown selected, to copy by hand (as
// InviteLink does). Clicks and keys stay here: a message box closes on any.
import { nextTick, ref } from 'vue'
import { logText } from '../log'
import { catalog, DEFAULT_RELAY, network, settings } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const copied = ref(false)
const shown = ref('')
const manual = ref<HTMLTextAreaElement>()

const header = () => [
  `warmux ${__BUILD__.commit} (${__BUILD__.time}), engine ${catalog.value?.version ?? '?'}, ${location.origin}${location.pathname}`,
  navigator.userAgent,
  `relay: ${settings.relay || DEFAULT_RELAY}`,
  `touch: ${matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0}`,
  `copied: ${new Date().toISOString()}`,
]

async function copy() {
  play('clic')
  const text = logText(header(), [network.value?.password])
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => (copied.value = false), 2500)
  } catch {
    shown.value = text
    nextTick(() => manual.value?.select())
  }
}
</script>

<template>
  <div class="copy-log" @click.stop @keydown.stop>
    <button type="button" class="small bold" @click="copy"><span aria-live="polite">{{ copied ? t('Log copied') : t('Copy log') }}</span></button>
    <textarea v-if="shown" ref="manual" class="wx-input small" readonly :value="shown" :aria-label="t('Copy log')" @focus="($event.target as HTMLTextAreaElement).select()" />
  </div>
</template>

<style scoped>
.copy-log { display: grid; justify-items: center; gap: var(--margin); }
button {
  min-height: var(--hit); padding: 2px var(--gap); border: 1px solid var(--c-box-border); border-radius: var(--radius-s); background: none; color: var(--c-text);
}
button:hover, button:focus-visible { border-color: var(--c-hover-edge); background: var(--c-hover-bg); color: var(--c-text-hover); outline: none; }
textarea { width: min(80vw, 30em); height: 8em; font: 11px/1.3 monospace; }
</style>
