<script setup lang="ts">
// SpinButtonWithPicture / ComboBox (gui/spin_button_picture.cpp, combo_box.cpp):
// picture inside a progress annulus, «/» arrows, value in white, label below.
// Tap the left half to decrease, the right half to increase (as the original),
// or turn it like a real dial: drag around its centre, the value follows the
// angle turned (the whole range is one turn of the annulus' arc). Read-only
// in a disabled fieldset, as native controls.
import { computed, ref } from 'vue'
import { art } from '../store'
import { t } from '../i18n'

const value = defineModel<number | string>({ required: true })
const props = defineProps<{
  label: string; icon: string
  min?: number; max?: number; step?: number; unit?: string
  choices?: { value: string; label: string }[]
}>()

const index = computed(() => props.choices?.findIndex((c) => c.value === value.value) ?? 0)
const fraction = computed(() => props.choices
  ? index.value / Math.max(1, props.choices.length - 1)
  : ((value.value as number) - props.min!) / (props.max! - props.min!))
const canDec = computed(() => (props.choices ? index.value > 0 : (value.value as number) > props.min!))
const canInc = computed(() => (props.choices ? index.value < props.choices.length - 1 : (value.value as number) < props.max!))
const shown = computed(() => (props.choices ? props.choices[index.value]?.label ?? '' : `${value.value}${props.unit ?? ''}`))

const root = ref<HTMLElement>()
const readonly = () => !!root.value?.closest('fieldset:disabled')

function change(d: 1 | -1) {
  if (readonly()) return
  if (d < 0 ? !canDec.value : !canInc.value) return
  if (props.choices) value.value = props.choices[index.value + d].value
  else value.value = Math.min(props.max!, Math.max(props.min!, (value.value as number) + d * (props.step ?? 1)))
}
const OPEN = 55 // degrees, OPEN_ANGLE 0.96 rad

function setFraction(f: number) {
  if (readonly()) return
  f = Math.min(1, Math.max(0, f))
  const before = value.value
  if (props.choices) value.value = props.choices[Math.round(f * (props.choices.length - 1))].value
  else {
    const step = props.step ?? 1
    value.value = Math.min(props.max!, props.min! + Math.round((f * (props.max! - props.min!)) / step) * step)
  }
  if (value.value !== before) navigator.vibrate?.(4)
}

// Turning: the pointer's angle around the centre, unwrapped, from where it was
// grabbed. A press that never turns stays a tap on the « or » half.
const TURN_PX = 8
let drag: { cx: number; cy: number; x: number; y: number; last: number; turned: number; from: number; turning: boolean } | null = null
const angle = (e: PointerEvent) => (Math.atan2(e.clientY - drag!.cy, e.clientX - drag!.cx) * 180) / Math.PI
function grab(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  drag = { cx: box.left + box.width / 2, cy: box.top + box.height / 2, x: e.clientX, y: e.clientY, last: 0, turned: 0, from: fraction.value, turning: false }
  drag.last = angle(e)
}
function turn(e: PointerEvent) {
  if (!drag) return
  if (!drag.turning) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < TURN_PX) return
    drag.turning = true
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const a = angle(e)
  drag.turned += ((a - drag.last + 540) % 360) - 180
  drag.last = a
  setFraction(drag.from + drag.turned / (360 - OPEN))
}
let turnedLast = false // the click that ends a turn is no tap
function release() { turnedLast = !!drag?.turning; drag = null }
function tap(e: MouseEvent) { if (turnedLast) e.stopPropagation(); turnedLast = false }
const ring = computed(() => ({ '--sweep': `${(360 - OPEN) * fraction.value}deg` }))
</script>

<template>
  <div ref="root" class="spin" role="spinbutton" :aria-label="label" :aria-valuetext="shown" tabindex="0"
       @keydown.left.prevent="change(-1)" @keydown.down.prevent="change(-1)"
       @keydown.right.prevent="change(1)" @keydown.up.prevent="change(1)"
       @wheel.prevent="change($event.deltaY > 0 ? -1 : 1)">
    <div class="torus" :style="ring" @pointerdown="grab" @pointermove="turn" @pointerup="release" @pointercancel="release" @click.capture="tap">
      <img :src="art('menu/annulus_background.png')" alt="" />
      <i class="progress" />
      <img :src="art('menu/annulus_foreground.png')" alt="" />
      <img class="picture" :src="art(icon)" alt="" />
      <span class="value" :style="{ '--chars': shown.length }">{{ shown }}</span>
      <button type="button" class="half dec" :class="{ hidden: !canDec }" :aria-label="t('Decrease')" @click="change(-1)"><i :style="{ backgroundImage: `url(${art('menu/left.png')})` }" /></button>
      <button type="button" class="half inc" :class="{ hidden: !canInc }" :aria-label="t('Increase')" @click="change(1)"><i :style="{ backgroundImage: `url(${art('menu/right.png')})` }" /></button>
    </div>
    <span class="label">{{ label }}</span>
  </div>
</template>

<style scoped>
.spin {
  position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--margin);
  min-width: calc(110 * var(--px)); height: 100%; min-height: calc(130 * var(--px)); user-select: none;
}
.torus { position: relative; width: var(--torus); height: var(--torus); flex: none; touch-action: none; cursor: grab; }
.torus > * { position: absolute; inset: 0; margin: auto; }
.torus img { width: 100%; height: 100%; }
.torus .picture { width: auto; height: auto; max-width: 60%; max-height: 60%; }
.progress {
  width: calc(var(--torus) * 70 / 110); height: calc(var(--torus) * 70 / 110); border-radius: 50%;
  background: conic-gradient(from 207.5deg, var(--c-annulus) var(--sweep), transparent 0);
  mask: radial-gradient(closest-side, transparent calc(25 / 35 * 100%), #000 calc(25 / 35 * 100% + 0.5px));
}
.value {
  top: auto; bottom: calc(var(--torus) * 18 / 110); height: fit-content; width: max-content; max-width: 100%; text-align: center; line-height: 1;
  color: var(--c-text-light); text-shadow: 1px 1px 0 #000; white-space: nowrap;
  font-size: min(var(--f-option), var(--torus) * 1.6 / var(--chars)); /* long values shrink to fit the ring */
}
.label { font-size: var(--f-option); text-align: center; line-height: 1.1; max-width: 100%; overflow-wrap: break-word; hyphens: auto; }
.torus > .half {
  inset: 0 auto auto; margin: 0; height: 100%; width: calc(50% + 10 * var(--px)); border: 0; padding: 0;
  background: none;
}
.half i {
  position: absolute; top: calc(12 * var(--px)); width: calc(20 * var(--px)); height: calc(20 * var(--px));
  background: no-repeat 0 0 / 200% 100%;
}
.torus > .dec { right: 50%; }
.torus > .inc { left: 50%; }
/* At the torus' top corners, as the original (IMG_BUTTONS_W, _H: 5, 12); the halves overhang it by 10. */
.dec i { left: calc(15 * var(--px)); }
.inc i { right: calc(15 * var(--px)); }
.half:hover i { background-position: 100% 0; }
.hidden, fieldset:disabled .half { visibility: hidden; }
fieldset:disabled .torus { cursor: default; }
</style>
