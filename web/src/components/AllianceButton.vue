<script setup lang="ts">
// A team's alliance (TeamGroup): teams of one alliance fight on the same side.
// Its colour (TeamGroup::Colors) and number, worded, so neither colour alone
// nor a bare dot has to explain it. A click takes the next of the 8.
import { t } from '../i18n'

defineProps<{ group: number; disabled?: boolean }>()
defineEmits<{ change: [group: number] }>()
const COLORS = ['#000', '#f00', '#0f0', '#00f', 'rgb(68 120 51)', '#ff69b4', '#ff0', 'rgb(255 192 0)']
const LIGHT = new Set([2, 6, 7]) // a dark number reads on these
</script>

<template>
  <button type="button" class="alliance" :disabled="disabled" :aria-label="t('Alliance (change)')" :title="t('Alliance (change)')"
          @click="$emit('change', (group + 1) % COLORS.length)">
    <span class="dot" :class="{ light: LIGHT.has(group) }" :style="{ background: COLORS[group] }">{{ group + 1 }}</span>
    <span class="small bold">{{ t('Alliance') }}</span>
  </button>
</template>

<style scoped>
.alliance {
  flex: none; display: grid; justify-items: center; gap: 1px; padding: 0; border: 0; background: none; color: inherit; cursor: pointer;
  min-width: var(--hit); min-height: var(--hit);
}
.alliance:disabled { cursor: default; opacity: 1; } /* another player's: shown, not changed */
.dot {
  display: grid; place-items: center; width: calc(30 * var(--px)); aspect-ratio: 1; border-radius: 50%;
  border: var(--border) solid var(--c-box-border); color: #fff; font-weight: var(--bold); font-size: var(--f-small);
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.8);
  box-shadow: inset 0 calc(-4 * var(--px)) calc(6 * var(--px)) rgb(0 0 0 / 0.35), inset 0 calc(3 * var(--px)) calc(4 * var(--px)) rgb(255 255 255 / 0.55);
  transition: transform var(--dur);
}
.dot.light { color: #222; text-shadow: 0 1px 1px rgb(255 255 255 / 0.6); }
.alliance:hover:not(:disabled) .dot, .alliance:focus-visible .dot { transform: scale(1.08); }
.alliance:focus-visible { outline: none; }
</style>
