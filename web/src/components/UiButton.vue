<script setup lang="ts">
// The one button. `icon` is an image from the original menu art.
defineProps<{ icon?: string; variant?: 'primary' | 'ghost' | 'danger'; small?: boolean }>()
</script>

<template>
  <button type="button" class="btn" :class="[variant, { small }]">
    <img v-if="icon" :src="icon" alt="" />
    <span><slot /></span>
  </button>
</template>

<style scoped>
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: var(--s-2);
  min-height: var(--hit); min-width: var(--hit); padding: var(--s-1) var(--s-4);
  border: 1px solid var(--c-line); border-radius: var(--r-round);
  background: var(--c-surface-2); font-weight: 700; cursor: pointer;
  transition: transform var(--dur-1) var(--ease), background var(--dur-1);
  touch-action: manipulation; user-select: none;
}
.btn:hover { background: rgb(110 110 190 / 0.9); }
.btn:active { transform: scale(0.96); }
.btn:disabled { opacity: 0.45; pointer-events: none; }
.btn img { width: 1.6em; height: 1.6em; object-fit: contain; }
.primary { background: var(--c-accent); color: var(--c-accent-ink); border-color: transparent; }
.primary:hover { background: #ffe07a; }
.ghost { background: var(--c-surface-3); }
.danger { background: var(--c-danger); border-color: transparent; }
.small { padding-inline: var(--s-3); font-size: var(--t-small); }
</style>
