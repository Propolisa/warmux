<script setup lang="ts">
// Tabs and segmented choices: one row of options, one selected.
const value = defineModel<string>({ required: true })
defineProps<{ options: { id: string; label: string }[]; label: string }>()
</script>

<template>
  <div class="tabs" role="radiogroup" :aria-label="label">
    <button
      v-for="o in options" :key="o.id" type="button" role="radio"
      :aria-checked="value === o.id" @click="value = o.id"
    >{{ o.label }}</button>
  </div>
</template>

<style scoped>
.tabs {
  display: flex; gap: 2px; padding: 3px; border-radius: var(--r-round);
  background: var(--c-surface-3); overflow-x: auto; scrollbar-width: none;
}
button {
  flex: 1; min-height: calc(var(--hit) - 6px); padding: 0 var(--s-3); border: 0;
  border-radius: var(--r-round); background: none; font-weight: 700; white-space: nowrap; cursor: pointer;
  transition: background var(--dur-1);
}
button[aria-checked='true'] { background: var(--c-accent); color: var(--c-accent-ink); }
</style>
