<script setup lang="ts">
// A floating joystick: the thumb lands anywhere in the zone and that point
// becomes the stick's center; the knob follows it within RADIUS. Reports the
// deflection past the dead zone (-1..1 on each axis, y down; axis.ts), and
// 0, 0 when the thumb lifts. At rest the stick waits in the middle of its
// zone, with the arrows of what it does (tiles of the original touch bar).
import { ref } from 'vue'
import { deflection } from '../input/axis'

defineProps<{ arrows: ('up' | 'down' | 'left' | 'right')[] }>()
const emit = defineEmits<{ move: [x: number, y: number] }>()

const RADIUS = 56 // px of travel for full speed
const TILE = { up: 433, down: 490, left: 3, right: 60 } // x in background_control_interface.png
const zone = ref<HTMLElement>()
// While touched: the thumb's landing point, on the page (the math) and in the
// zone (the picture), so that the zone moving (HUD changes) doesn't move the stick.
const center = ref<[number, number] | null>(null)
let origin: [number, number] = [0, 0]
const knob = ref<[number, number]>([0, 0])
let finger = -1

function down(e: PointerEvent) {
  if (finger >= 0) return
  finger = e.pointerId
  zone.value!.setPointerCapture(e.pointerId)
  const r = zone.value!.getBoundingClientRect()
  origin = [e.clientX, e.clientY]
  center.value = [e.clientX - r.left, e.clientY - r.top]
  navigator.vibrate?.(8)
  move(e)
}
function move(e: PointerEvent) {
  if (e.pointerId !== finger || !center.value) return
  const dx = e.clientX - origin[0], dy = e.clientY - origin[1]
  const scale = Math.min(1, RADIUS / (Math.hypot(dx, dy) || 1))
  knob.value = [dx * scale, dy * scale]
  emit('move', ...deflection(dx / RADIUS, dy / RADIUS))
}
function up(e: PointerEvent) {
  if (e.pointerId !== finger) return
  finger = -1
  center.value = null
  knob.value = [0, 0]
  emit('move', 0, 0)
}
</script>

<template>
  <div ref="zone" class="zone" @pointerdown.prevent="down" @pointermove="move" @pointerup="up" @pointercancel="up">
    <div
      class="base" :class="{ on: center }"
      :style="center ? { left: `${center[0]}px`, top: `${center[1]}px` } : undefined"
    >
      <i v-for="a in arrows" :key="a" class="tile" :class="a" :style="{ '--x': TILE[a] }" />
      <span class="knob" :style="{ translate: `${knob[0]}px ${knob[1]}px` }" />
    </div>
  </div>
</template>

<style scoped>
.zone { width: var(--zone); height: var(--zone); touch-action: none; }
.base {
  --r: 56px; --b: 30px;
  position: absolute; left: 50%; top: 50%; width: calc(2 * var(--r)); height: calc(2 * var(--r)); translate: -50% -50%;
  border: 1px solid rgb(124 124 124); border-radius: 50%; pointer-events: none;
  background: rgb(255 255 255 / 0.6); box-shadow: 0 2px 6px rgb(0 0 0 / 0.35); opacity: 0.7;
  transition: opacity var(--dur);
}
.base.on { opacity: 1; }
.knob {
  position: absolute; inset: 0; margin: auto; width: 52px; height: 52px; border-radius: 50%;
  border: 1px solid rgb(124 124 124); background: rgb(255 255 255 / 0.85); box-shadow: 0 2px 6px rgb(0 0 0 / 0.4);
}
.on .knob { background: rgb(255 192 0 / 0.9); }
/* The arrows at the rim (.tile: TouchControls.vue). */
.tile { position: absolute; margin: auto; opacity: 0.8; }
.tile.up { inset: 2px 0 auto; }
.tile.down { inset: auto 0 2px; }
.tile.left { inset: 0 auto 0 2px; }
.tile.right { inset: 0 2px 0 auto; }
</style>
