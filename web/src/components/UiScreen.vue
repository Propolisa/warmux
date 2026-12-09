<script setup lang="ts">
// Standard menu screen: title bar with Back, scrolling body, optional sticky footer.
import UiButton from './UiButton.vue'
import { go } from '../store'

defineProps<{ title: string }>()
</script>

<template>
  <section class="screen">
    <header>
      <UiButton variant="ghost" aria-label="Back" @click="go('main')">‹</UiButton>
      <h2>{{ title }}</h2>
      <slot name="actions" />
    </header>
    <div class="body"><slot /></div>
    <footer v-if="$slots.footer"><slot name="footer" /></footer>
  </section>
</template>

<style scoped>
.screen {
  display: flex; flex-direction: column; height: 100%;
  max-width: var(--content-max); margin: 0 auto;
  padding: calc(var(--safe-t) + var(--s-2)) calc(var(--safe-r) + var(--s-2)) 0 calc(var(--safe-l) + var(--s-2));
}
header { display: flex; align-items: center; gap: var(--s-3); padding-bottom: var(--s-2); }
header h2 { flex: 1; text-shadow: 0 2px 6px rgb(0 0 0 / 0.5); }
.body {
  flex: 1; overflow-y: auto; overscroll-behavior: contain;
  background: var(--c-surface); border: 1px solid var(--c-line); border-radius: var(--r-3);
  padding: var(--s-4); box-shadow: var(--shadow); backdrop-filter: blur(6px);
}
footer {
  display: flex; justify-content: flex-end; gap: var(--s-2);
  padding: var(--s-2) 0 calc(var(--safe-b) + var(--s-2));
}
.screen:not(:has(footer)) { padding-bottom: calc(var(--safe-b) + var(--s-2)); }
</style>
