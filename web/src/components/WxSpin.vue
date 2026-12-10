<script setup lang="ts">
// SpinButtonWithPicture / ComboBox (gui/spin_button_picture.cpp, combo_box.cpp):
// picture inside a progress annulus, «/» arrows, value in white, label below.
// Tap the left half to decrease, the right half to increase (as the original).
import { computed } from 'vue'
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

function change(d: 1 | -1) {
  if (d < 0 ? !canDec.value : !canInc.value) return
  if (props.choices) value.value = props.choices[index.value + d].value
  else value.value = Math.min(props.max!, Math.max(props.min!, (value.value as number) + d * (props.step ?? 1)))
}
const OPEN = 55 // degrees, OPEN_ANGLE 0.96 rad
const ring = computed(() => ({ '--sweep': `${(360 - OPEN) * fraction.value}deg` }))
</script>

<template>
  <div class="spin" role="spinbutton" :aria-label="label" :aria-valuetext="shown" tabindex="0"
       @keydown.left.prevent="change(-1)" @keydown.down.prevent="change(-1)"
       @keydown.right.prevent="change(1)" @keydown.up.prevent="change(1)"
       @wheel.prevent="change($event.deltaY > 0 ? -1 : 1)">
    <div class="torus" :style="ring">
      <img :src="art('menu/annulus_background.png')" alt="" />
      <i class="progress" />
      <img :src="art('menu/annulus_foreground.png')" alt="" />
      <img class="picture" :src="art(icon)" alt="" />
      <span class="value">{{ shown }}</span>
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
.torus { position: relative; width: var(--torus); height: var(--torus); flex: none; }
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
  color: var(--c-text-light); text-shadow: 1px 1px 0 #000; font-size: var(--f-option);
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
.dec i { left: calc(5 * var(--px)); }
.inc i { right: calc(5 * var(--px)); }
.half:hover i { background-position: 100% 0; }
.hidden { visibility: hidden; }
</style>
