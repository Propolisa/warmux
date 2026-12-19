<script setup lang="ts">
// ButtonPic (gui/big/button_pic.cpp): 100px picture, small label under it;
// hover draws a thin red frame and darkens the label.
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
  display: flex; flex-direction: column; align-items: center; justify-content: space-between;
  width: calc(120 * var(--px)); height: calc(110 * var(--px)); padding: 0 0 calc(3 * var(--px));
  border: 1px solid transparent; border-radius: var(--radius); background: none; color: var(--c-text); font-size: var(--f-small);
}
.pic:focus-visible { border-color: var(--c-hover-frame); color: var(--c-text-hover); outline: none; }
@media (hover: hover) { .pic:hover { border-color: var(--c-hover-frame); color: var(--c-text-hover); } } /* not a tap's leftover */
.pic img { width: calc(var(--icon) - 4 * var(--px)); height: calc(var(--icon) - 4 * var(--px)); object-fit: contain; flex: none; }
.pic span { line-height: 1.2; white-space: nowrap; font-weight: var(--bold); }
</style>
