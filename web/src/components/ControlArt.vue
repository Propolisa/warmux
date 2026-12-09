<script setup lang="ts">
// The picture of one touch control (see controls.ts).
import { computed } from 'vue'
import { CONTROL_BAR, type TouchControl } from '../controls'
import { art } from '../store'

const props = defineProps<{ control: TouchControl }>()
const style = computed(() => {
  const c = props.control
  if (c.crop) {
    const [x, y, w, h] = c.crop
    return {
      backgroundImage: `url(${art(CONTROL_BAR.src)})`,
      backgroundSize: `${(CONTROL_BAR.w / w) * 100}% ${(CONTROL_BAR.h / h) * 100}%`,
      backgroundPosition: `${(x / (CONTROL_BAR.w - w || 1)) * 100}% ${(y / (CONTROL_BAR.h - h || 1)) * 100}%`,
      aspectRatio: `${w} / ${h}`,
      transform: c.flip ? 'scaleX(-1)' : undefined,
    }
  }
  return { backgroundImage: c.img ? `url(${art(c.img)})` : undefined, backgroundSize: 'contain', width: '100%' }
})
</script>

<template>
  <i class="art" :style="style" aria-hidden="true">
    <svg v-if="control.icon" viewBox="0 0 24 24"><path :d="control.icon" /></svg>
  </i>
</template>

<style scoped>
.art { display: grid; place-items: center; height: 100%; max-width: 100%; background: no-repeat center; border-radius: 22%; }
svg { width: 60%; height: 60%; fill: none; stroke: var(--c-text); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
</style>
