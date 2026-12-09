<script setup lang="ts">
const value = defineModel<boolean>({ required: true })
defineProps<{ label: string }>()
</script>

<template>
  <label class="row">
    <span>{{ label }}</span>
    <input v-model="value" type="checkbox" role="switch" />
  </label>
</template>

<style scoped>
input {
  appearance: none; width: 3.2em; height: 1.8em; border-radius: var(--r-round); margin: 0;
  background: var(--c-surface-3); border: 1px solid var(--c-line); position: relative; cursor: pointer;
  transition: background var(--dur-2);
}
input::after {
  content: ''; position: absolute; inset: 0.2em auto 0.2em 0.2em; aspect-ratio: 1;
  border-radius: 50%; background: var(--c-ink); transition: translate var(--dur-2) var(--ease);
}
input:checked { background: var(--c-ok); }
input:checked::after { translate: 1.4em; }
</style>
