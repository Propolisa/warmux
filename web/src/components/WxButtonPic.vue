<script setup lang="ts">
// ButtonPic (gui/big/button_pic.cpp): 100px picture, small label under it;
// pointed at, it lifts: a light card behind it, the box's blue edge, the picture a little larger.
import { art } from '../store'

defineProps<{ icon: string; label: string }>()
</script>

<template>
  <button type="button" class="pic">
    <img :src="art(icon)" alt="" />
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.pic {
  /* (the label well inside the card: room under it as at the sides) */
  display: flex; flex-direction: column; align-items: center; gap: calc(4 * var(--px));
  width: calc(120 * var(--px)); padding: calc(6 * var(--px)) calc(6 * var(--px)) calc(10 * var(--px));
  border: 1px solid transparent; border-radius: var(--radius); background: none; color: var(--c-text); font-size: var(--f-small);
}
.pic { transition: background-color var(--dur), border-color var(--dur), box-shadow var(--dur), translate var(--dur); }
.pic:focus-visible, .pic:hover { outline: none; }
.pic:focus-visible { border-color: var(--c-accent); background: var(--c-hover-bg); color: var(--c-text-hover); }
@media (hover: hover) { /* (not a tap's leftover) */
  .pic:hover { border-color: var(--c-hover-edge); background: var(--c-hover-bg); box-shadow: var(--c-hover-shadow); color: var(--c-text-hover); translate: 0 calc(-1 * var(--px)); }
  .pic:hover img { scale: 1.05; }
}
.pic:active { translate: 0 0; box-shadow: none; }
.pic img { transition: scale var(--dur); width: calc(var(--icon) - 8 * var(--px)); height: calc(var(--icon) - 8 * var(--px)); object-fit: contain; flex: none; }
.pic span { line-height: 1.25; white-space: nowrap; font-weight: var(--bold); }
</style>
