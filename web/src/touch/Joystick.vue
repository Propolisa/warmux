<script setup lang="ts">
// A floating joystick: the thumb lands anywhere in the zone and that point
// becomes the stick's center; the knob follows it within RADIUS. Reports the
// deflection past the dead zone (-1..1 on each axis, y down; axis.ts), and
// 0, 0 when the thumb lifts. At rest the stick waits in the middle of its zone.
import { ref } from 'vue'
import { deflection } from '../input/axis'

const emit = defineEmits<{ move: [x: number, y: number] }>()

const RADIUS = 56 // px of travel for full speed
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
      <span class="knob" :style="{ translate: `${knob[0]}px ${knob[1]}px` }" />
    </div>
  </div>
</template>

<style scoped>
.zone { width: var(--zone); height: var(--zone); touch-action: none; }
/* A socket (the ring) and a knob, drawn in CSS: crisp at any pixel ratio. */
.base {
  position: absolute; left: 50%; top: 50%; width: 112px; height: 112px; translate: -50% -50%; /* 2 × RADIUS */
  border: 2px solid var(--c-touch-edge); border-radius: 50%; pointer-events: none;
  background: var(--c-touch); box-shadow: inset 0 2px 8px rgb(0 0 0 / 0.25), var(--touch-shadow); opacity: 0.7;
  transition: opacity var(--dur);
}
.base.on { opacity: 1; }
.knob {
  position: absolute; inset: 0; margin: auto; width: 52px; height: 52px; border-radius: 50%;
  border: 2px solid var(--c-touch-edge); background: radial-gradient(circle at 40% 35%, white, var(--c-touch-knob));
  box-shadow: var(--touch-shadow);
}
.on .knob { background: radial-gradient(circle at 40% 35%, white, var(--c-orange)); }
</style>
