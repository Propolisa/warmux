<script setup lang="ts">
// The replay toolbar's buttons (interface/not_skin/background_replay.png),
// redrawn in SVG: glossy green shapes in a thick dark green outline, a
// darker lower half and a white glint. `play` is the original's single
// triangle (also its "slower" button), `fast` its double one; `pause` (two
// bars in the same style) shows while the replay plays.
import { useId } from 'vue'
import { abacus } from '../store'
const TEXT = { play: '>', pause: '||', stop: '[]', fast: '>>' }
defineProps<{ kind: 'play' | 'pause' | 'stop' | 'fast' }>()
const id = `ri${useId()}` // clip paths of this instance
// One rounded triangle of the art (42 × 56 in its 79 px high bar).
const TRIANGLE = 'M5 9 Q5 3 10.5 5.5 L37 24 Q42 28 37 32.5 L10.5 51 Q5 54 4.5 48 Q2.5 28 5 9 Z'
const SHADE = 'M2 30 Q20 38 42 29 L42 60 L2 60 Z' // the darker lower part
const GLINT = 'M10 11.5 Q15 12.5 19 16.5' // the white highlight
</script>

<template>
  <b v-if="abacus" aria-hidden="true">{{ TEXT[kind] }}</b>
  <svg v-else-if="kind === 'stop'" class="ri" viewBox="0 0 56 56" aria-hidden="true">
    <defs><clipPath :id="`${id}-sq`"><rect x="5" y="5" width="46" height="46" rx="1.5" /></clipPath></defs>
    <rect x="5" y="5" width="46" height="46" rx="1.5" fill="#2aaf18" />
    <g :clip-path="`url(#${id}-sq)`">
      <path d="M2 41 L54 38 L54 54 L2 54 Z" fill="#208c11" />
      <path d="M6 6 H50 V16 Q48 12 44 11 H6 Z" fill="#fff" />
    </g>
    <rect x="5" y="5" width="46" height="46" rx="1.5" fill="none" stroke="#0d3c07" stroke-width="5" stroke-linejoin="round" />
  </svg>
  <svg v-else-if="kind === 'pause'" class="ri" viewBox="0 0 44 58" aria-hidden="true">
    <defs><clipPath :id="`${id}-bars`"><rect x="7" y="6" width="11" height="46" rx="3" /><rect x="26" y="6" width="11" height="46" rx="3" /></clipPath></defs>
    <g fill="#2aaf18"><rect x="7" y="6" width="11" height="46" rx="3" /><rect x="26" y="6" width="11" height="46" rx="3" /></g>
    <path :d="SHADE" fill="#208c11" :clip-path="`url(#${id}-bars)`" />
    <g fill="none" stroke="#0d3c07" stroke-width="5" stroke-linejoin="round">
      <rect x="7" y="6" width="11" height="46" rx="3" /><rect x="26" y="6" width="11" height="46" rx="3" />
    </g>
    <g stroke="#fff" stroke-width="2.5" stroke-linecap="round"><path d="M11 11 V17" /><path d="M30 11 V17" /></g>
  </svg>
  <svg v-else class="ri" :viewBox="kind === 'fast' ? '0 0 72 58' : '0 0 44 58'" aria-hidden="true">
    <g v-for="dx in kind === 'fast' ? [0, 28] : [0]" :key="dx" :transform="`translate(${dx} 0)`">
      <clipPath :id="`${id}-${dx}`"><path :d="TRIANGLE" /></clipPath>
      <path :d="TRIANGLE" fill="#2aaf18" />
      <path :d="SHADE" fill="#208c11" :clip-path="`url(#${id}-${dx})`" />
      <path :d="TRIANGLE" fill="none" stroke="#0d3c07" stroke-width="5" stroke-linejoin="round" />
      <path :d="GLINT" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" />
    </g>
  </svg>
</template>

<style scoped>
.ri { display: block; width: 100%; height: 100%; overflow: visible; }
</style>
