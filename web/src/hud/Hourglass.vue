<script setup lang="ts">
// The bar's hourglass (interface/whitetheme/clock.png, clock_emergency.png),
// drawn in SVG: white plates, translucent glass, sand that drains over the
// turn; in the last seconds it beats, as the emergency sprite does.
import { computed, useId } from 'vue'

const props = defineProps<{ left: number; total: number; emergency: boolean }>()
// Share of the sand still on top, a second ahead: the CSS transition runs to it.
const top = computed(() => (props.emergency || !props.total ? 0 : Math.max(0, Math.min(1, (props.left - 1) / props.total))))
const clip = `hourglass-${useId()}`
const glass = 'M11 9.5H29C29 13.5 23.5 17 21.8 19.4V20.6C23.5 23 29 26.5 29 30.5H11C11 26.5 16.5 23 18.2 20.6V19.4C16.5 17 11 13.5 11 9.5Z'
</script>

<template>
  <svg class="hourglass" :class="{ emergency }" viewBox="5 3 30 34" aria-hidden="true">
    <defs>
      <clipPath :id="clip"><path :d="glass" /></clipPath>
    </defs>
    <path :d="glass" fill="rgb(255 255 255 / 0.76)" />
    <g :clip-path="`url(#${clip})`" fill="#ead582">
      <!-- top bulb: its sand surface sinks toward the neck -->
      <rect class="sand" x="10" y="9.5" width="20" height="10.5" :style="{ transform: `scaleY(${top})` }" />
      <!-- bottom bulb: the sand piles up from the bottom -->
      <rect class="sand pile" x="10" y="20" width="20" height="10.5" :style="{ transform: `scaleY(${1 - top})` }" />
      <rect v-if="top > 0 && top < 1" x="19.6" y="19" width="0.8" height="11.5" />
    </g>
    <path :d="glass" fill="none" stroke="rgb(40 40 40 / 0.8)" stroke-width="0.9" />
    <path :d="glass" fill="none" stroke="rgb(184 184 184 / 0.9)" stroke-width="0.8" transform="translate(20 20) scale(0.92 0.95) translate(-20 -20)" />
    <rect x="9.5" y="5.5" width="21" height="4" rx="1" fill="#fefdf8" stroke="#2e2e2e" />
    <rect x="9.5" y="30.5" width="21" height="4" rx="1" fill="#f1f1f1" stroke="#2e2e2e" />
  </svg>
</template>

<style scoped>
.hourglass { display: block; overflow: visible; }
.sand { transform-box: fill-box; transform-origin: 50% 100%; transition: transform 1s linear; }
@media (prefers-reduced-motion: reduce) { .sand { transition: none; } }
/* clock_emergency: 6 frames of 70 ms, the glass shrinks and swells back. */
.emergency { animation: beat 420ms steps(1) infinite; transform-origin: 50% 55%; }
@keyframes beat {
  0% { scale: 0.8; } 16.7% { scale: 0.5; } 33.3% { scale: 0.22; } 50% { scale: 0.5; } 66.7% { scale: 0.85; } 83.3% { scale: 1.05; }
}
@media (prefers-reduced-motion: reduce) { .emergency { animation: none; } }
</style>
