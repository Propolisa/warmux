<script setup lang="ts">
// On-screen controls: each button presses the engine's default key for its
// action (see controls.ts and engine/keys.ts). Pointer capture keeps a held
// button pressed while the finger slides; multi-touch works per button.
import { computed } from 'vue'
import { TOUCH_CONTROLS, type TouchControl } from '../controls'
import { sendAction } from '../engine/keys'
import { catalog } from '../store'

const emit = defineEmits<{ pause: [] }>()
const canvas = () => document.getElementById('canvas')!
const binding = (action: string) => catalog.value!.keyBindings.find((b) => b.action === action)!
const zones = computed(() => (['move', 'act', 'top'] as const).map((z) => TOUCH_CONTROLS.filter((c) => c.zone === z)))

function press(e: PointerEvent, c: TouchControl) {
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  el.classList.add('down')
  sendAction(canvas(), binding(c.action), true)
  if (!c.hold) release(e, c)
}
function release(e: PointerEvent, c: TouchControl) {
  const el = e.currentTarget as HTMLElement
  if (c.hold && !el.classList.contains('down')) return
  if (c.hold || e.type === 'pointerdown') sendAction(canvas(), binding(c.action), false)
  el.classList.remove('down')
}
</script>

<template>
  <div class="touch" @contextmenu.prevent>
    <button type="button" class="pause" aria-label="Pause" @click="emit('pause')">
      <svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14" /></svg>
    </button>
    <div v-for="(zone, i) in zones" :key="i" :class="['zone', ['move', 'act', 'top'][i]]">
      <button
        v-for="c in zone" :key="c.action" type="button" :class="[`a-${c.action}`, { big: c.big }]" :aria-label="c.label" :title="c.label"
        @pointerdown.prevent="press($event, c)" @pointerup="release($event, c)" @pointercancel="release($event, c)"
      ><svg viewBox="0 0 24 24"><path :d="c.icon" /></svg></button>
    </div>
  </div>
</template>

<style scoped>
.touch {
  position: fixed; inset: 0; z-index: var(--z-touch); pointer-events: none; user-select: none; -webkit-user-select: none;
  padding: calc(var(--safe-t) + 8px) calc(var(--safe-r) + 12px) calc(var(--safe-b) + 12px) calc(var(--safe-l) + 12px);
}
button {
  pointer-events: auto; touch-action: none; width: var(--touch-btn); height: var(--touch-btn); padding: 0;
  display: grid; place-items: center;
  border-radius: 50%; border: var(--border) solid var(--c-box-border); background: var(--c-touch);
  backdrop-filter: blur(2px); transition: background var(--dur), scale var(--dur);
}
button.down { background: var(--c-touch-active); scale: 0.94; }
svg { width: 55%; height: 55%; fill: none; stroke: var(--c-text); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.zone { position: absolute; display: grid; gap: 10px; }
.move { left: calc(var(--safe-l) + 12px); bottom: calc(var(--safe-b) + 12px); grid-auto-flow: column; }
.act {
  right: calc(var(--safe-r) + 12px); bottom: calc(var(--safe-b) + 12px);
  grid-template-areas: '. up high' 'back down shoot' '. jump shoot'; align-items: end;
}
.a-up { grid-area: up; } .a-down { grid-area: down; } .a-high_jump { grid-area: high; }
.a-back_jump { grid-area: back; } .a-jump { grid-area: jump; } .a-shoot { grid-area: shoot; }
.a-back_jump, .a-high_jump, .top button, .pause { width: calc(var(--touch-btn) * 0.75); height: calc(var(--touch-btn) * 0.75); }
.big { width: calc(var(--touch-btn) * 1.5); height: calc(var(--touch-btn) * 1.5); align-self: center; }
.big.down { animation: charge 2s linear forwards; }
@keyframes charge { to { box-shadow: 0 0 0 calc(var(--touch-btn) * 0.25) var(--c-touch-active); } }
.top { top: calc(var(--safe-t) + 8px); right: calc(var(--safe-r) + 12px); grid-auto-flow: column; }
.pause { position: absolute; top: calc(var(--safe-t) + 8px); left: calc(var(--safe-l) + 12px); }
</style>
