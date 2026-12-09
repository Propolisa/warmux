<script setup lang="ts">
// − value + for small integer ranges (team count, characters…).
import UiButton from './UiButton.vue'

const value = defineModel<number>({ required: true })
const props = defineProps<{ min: number; max: number; label: string }>()
const set = (v: number) => (value.value = Math.min(props.max, Math.max(props.min, v)))
</script>

<template>
  <div class="stepper" role="group" :aria-label="label">
    <UiButton small variant="ghost" :disabled="value <= min" :aria-label="`Fewer ${label}`" @click="set(value - 1)">−</UiButton>
    <output aria-live="polite">{{ value }}</output>
    <UiButton small variant="ghost" :disabled="value >= max" :aria-label="`More ${label}`" @click="set(value + 1)">+</UiButton>
  </div>
</template>

<style scoped>
.stepper { display: inline-flex; align-items: center; gap: var(--s-1); }
output { min-width: 2.2ch; text-align: center; font-weight: 700; font-variant-numeric: tabular-nums; }
</style>
