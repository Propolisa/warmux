<script setup lang="ts">
// On-screen controls: each button presses the engine's default key for its
// action (controls.ts, engine/keys.ts). Pointer capture keeps a held button
// pressed while the finger slides; every button handles its own finger.
import { computed } from 'vue'
import ControlArt from './ControlArt.vue'
import { TOUCH_CONTROLS, type TouchControl } from '../controls'
import { sendAction } from '../engine/keys'
import { catalog } from '../store'

const emit = defineEmits<{ pause: [] }>()
const LONG_PRESS_MS = 350
const canvas = () => document.getElementById('canvas')!
const send = (action: string, down: boolean) =>
  sendAction(canvas(), catalog.value!.keyBindings.find((b) => b.action === action)!, down)
const tap = (action: string) => { send(action, true); send(action, false) }
const zones = computed(() => (['move', 'act', 'top'] as const).map((z) => TOUCH_CONTROLS.filter((c) => c.zone === z)))

const timers = new Map<HTMLElement, number>()
function press(e: PointerEvent, c: TouchControl) {
  const el = e.currentTarget as HTMLElement
  try { el.setPointerCapture(e.pointerId) } catch { /* synthetic events */ }
  el.classList.add('down')
  if (c.hold) send(c.action, true)
  else if (c.longPress) timers.set(el, window.setTimeout(() => { timers.delete(el); tap(c.longPress!) }, LONG_PRESS_MS))
  else tap(c.action)
}
function release(e: PointerEvent, c: TouchControl) {
  const el = e.currentTarget as HTMLElement
  if (!el.classList.contains('down')) return
  el.classList.remove('down')
  if (c.hold) send(c.action, false)
  if (timers.has(el)) { clearTimeout(timers.get(el)); timers.delete(el); if (e.type === 'pointerup') tap(c.action) }
}
</script>

<template>
  <div class="touch" @contextmenu.prevent>
    <button type="button" class="pause" aria-label="Pause" @click="emit('pause')">
      <ControlArt :control="{ action: 'pause', label: 'Pause', zone: 'top', icon: 'M8 5v14M16 5v14' }" />
    </button>
    <div v-for="(zone, i) in zones" :key="i" :class="['zone', ['move', 'act', 'top'][i]]">
      <button
        v-for="c in zone" :key="c.action" type="button" :class="[`a-${c.action}`, { big: c.big }]" :aria-label="c.label" :title="c.label"
        @pointerdown.prevent="press($event, c)" @pointerup="release($event, c)" @pointercancel="release($event, c)"
      ><ControlArt :control="c" /></button>
    </div>
  </div>
</template>

<style scoped>
/* Buttons look like pieces of the original touch bar: light translucent
   rounded tiles (interface background_color, border_color). */
.touch {
  position: fixed; inset: 0; z-index: var(--z-touch); pointer-events: none; user-select: none; -webkit-user-select: none;
}
button {
  pointer-events: auto; touch-action: none; width: var(--touch-btn); height: var(--touch-btn); padding: 4px;
  display: grid; place-items: center; border-radius: 22%;
  border: var(--border) solid rgb(255 255 255 / 0.8); background: rgb(160 160 160 / 0.55);
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.35); transition: background var(--dur), scale var(--dur);
}
button.down { background: var(--c-touch-active); scale: 0.94; }
.zone { position: absolute; display: grid; gap: 8px; }
.move { left: calc(var(--safe-l) + 12px); bottom: calc(var(--safe-b) + 12px); grid-auto-flow: column; }
.act {
  right: calc(var(--safe-r) + 12px); bottom: calc(var(--safe-b) + 12px);
  grid-template-areas: 'timer up shoot' 'back down shoot' '. jump shoot'; align-items: center;
}
.a-up { grid-area: up; } .a-down { grid-area: down; } .a-weapon_more { grid-area: timer; }
.a-back_jump { grid-area: back; } .a-jump { grid-area: jump; } .a-shoot { grid-area: shoot; }
.a-back_jump, .a-weapon_more, .top button, .pause { width: calc(var(--touch-btn) * 0.75); height: calc(var(--touch-btn) * 0.75); }
.big { width: calc(var(--touch-btn) * 1.4); height: calc(var(--touch-btn) * 1.4); }
.big.down { animation: charge 2s linear forwards; }
@keyframes charge { to { box-shadow: 0 0 0 calc(var(--touch-btn) * 0.25) var(--c-touch-active); } }
.top { top: calc(var(--safe-t) + 8px); right: calc(var(--safe-r) + 12px); grid-auto-flow: column; }
.pause { position: absolute; top: calc(var(--safe-t) + 8px); left: calc(var(--safe-l) + 12px); }
</style>
