<script setup lang="ts">
// ButtonPic (gui/big/button_pic.cpp): 100px picture, small label under it;
// pointed at, it lifts: a light card behind it, the box's blue edge, the picture a little larger.
// What the picture shows ends just over the label (its transparent margin below measured once a picture).
import { ref } from 'vue'
import { art } from '../store'

defineProps<{ icon: string; label: string }>()
const empty = ref(0) // the picture's transparent part below what it shows (0 … 1)
const measured = new Map<string, number>()
function measure(e: Event) {
  const img = e.target as HTMLImageElement, known = measured.get(img.src)
  if (known !== undefined) { empty.value = known; return }
  try {
    const w = img.naturalWidth, h = img.naturalHeight, c = document.createElement('canvas')
    c.width = w; c.height = h
    const g = c.getContext('2d', { willReadFrequently: true })
    if (!g || !w || !h) return
    g.drawImage(img, 0, 0)
    const data = g.getImageData(0, 0, w, h).data
    let y = h - 1
    for (; y > 0; y--) { let seen = false; for (let x = 0; x < w; x++) if (data[4 * (y * w + x) + 3] > 24) { seen = true; break } if (seen) break }
    empty.value = (h - 1 - y) / h
    measured.set(img.src, empty.value)
  } catch { /* (another origin's picture: as it is) */ }
}
</script>

<template>
  <button type="button" class="pic" :style="{ '--empty': empty }">
    <img :src="art(icon)" alt="" @load="measure" />
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.pic {
  /* (the label well inside the card: room under it as at the sides) */
  display: flex; flex-direction: column; align-items: center;
  width: calc(120 * var(--px)); padding: calc(6 * var(--px)) calc(6 * var(--px)) calc(10 * var(--px));
  border: 1px solid transparent; border-radius: var(--radius); background: none; color: var(--c-text); font-size: var(--f-small);
}
.pic { transition: background-color var(--dur), border-color var(--dur), box-shadow var(--dur), translate var(--dur); }
.pic:focus-visible, .pic:hover { outline: none; }
.pic:focus-visible { border-color: var(--c-accent); background: var(--c-hover-bg); color: var(--c-text-hover); }
@media (hover: hover) { /* (not a tap's leftover) */
  .pic:hover { border-color: var(--c-hover-edge); background: var(--c-hover-bg); box-shadow: var(--c-hover-shadow); color: var(--c-text-hover); translate: 0 calc(-1 * var(--px)); }
  .pic:hover img { scale: 1.03; }
}
.pic:active { translate: 0 0; box-shadow: none; }
/* The labels in one line; each picture moved down by its own transparent margin below, so what it shows ends 4 px over
   its label (--pull: the labels' overlap of the pictures' boxes). */
.pic { --pull: 0px; }
.pic img { translate: 0 max(-2 * var(--px), var(--empty, 0) * (var(--icon) - 8 * var(--px)) - var(--pull) - 4 * var(--px)); /* (never up out of its card) */ transition: scale var(--dur); width: calc(var(--icon) - 8 * var(--px)); height: calc(var(--icon) - 8 * var(--px)); object-fit: contain; flex: none; }
.pic span { margin-top: calc(-1 * var(--pull)); line-height: 1.25; white-space: nowrap; font-weight: var(--bold); }
</style>
