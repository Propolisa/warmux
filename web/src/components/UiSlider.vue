<script setup lang="ts">
const value = defineModel<number>({ required: true })
defineProps<{ label: string; min?: number; max?: number }>()
</script>

<template>
  <label class="row">
    <span>{{ label }}</span>
    <span class="control">
      <input v-model.number="value" type="range" :min="min ?? 0" :max="max ?? 100" />
      <output>{{ value }}</output>
    </span>
  </label>
</template>

<style scoped>
.control { display: flex; align-items: center; gap: var(--s-2); flex: 1; max-width: 22rem; }
input { flex: 1; accent-color: var(--c-accent); height: var(--hit); }
output { min-width: 3ch; text-align: right; font-variant-numeric: tabular-nums; }
</style>
