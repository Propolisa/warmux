<script setup lang="ts">
// Controllers: starts listening to them, and says when one connects or leaves.
import { onMounted } from 'vue'
import { pad, startGamepads } from './gamepad'

onMounted(startGamepads)
</script>

<template>
  <Transition name="fade">
    <p v-if="pad.toast" class="pad-toast wx-box bold" role="status">{{ pad.toast }}</p>
  </Transition>
</template>

<style scoped>
.pad-toast {
  position: fixed; z-index: var(--z-overlay); top: calc(var(--safe-t) + 12px); left: 50%; translate: -50% 0;
  max-width: calc(100vw - 24px); padding: var(--margin) var(--gap); border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.4); pointer-events: none;
}
</style>
